/**
 * Agent backend (Cloudflare Worker shape, also runs on Node via node-server.js).
 *
 * Why this exists: the app on GitHub Pages is public, so no key can live in it.
 * This server holds the keys as environment secrets and answers these routes:
 *
 *   POST /chat   { agentId, agentName, role, tone, userName, facts[], history[], message }
 *                -> { text, engine }
 *   POST /tts    { text, voice, style, gender }
 *                -> audio (wav from Gemini, mp3 from the free fallback)
 *   POST /stt    multipart form field "audio" -> { text }
 *   GET  /task?agentId=...  -> { task }        the agent's current work, for the in-scene monitor
 *   POST /task   { agentId, title, status, detail, progress } -> { task }
 *   GET  /health -> provider state, quota cooldown, cache size, uptime
 *
 * Voice strategy (no billing on the Gemini project):
 *   Gemini TTS is the quality tier but the free key only allows a handful of
 *   requests per day, so every clip is cached forever and the server falls back
 *   to Google's free translate voice when the quota is spent. Both are cached,
 *   so a repeated line never costs a request again.
 *
 * Secrets (env vars on Render):
 *   GEMINI_API_KEY      Google AI Studio key (TTS + chat)
 *   OPENHANDS_API_KEY   optional, chat via OpenHands
 *   GROQ_API_KEY        Groq key (Orpheus Arabic TTS) — the workhorse voice
 *   AZURE_SPEECH_KEY / AZURE_SPEECH_REGION   optional, Azure neural TTS
 *   TTS_PROVIDER        groq | gemini | azure  (default groq; the rest stay as fallbacks)
 *   ALLOWED_ORIGIN      e.g. https://melsofany.github.io
 */

const TTS_MODEL_DEFAULT = 'gemini-3.8-flash-tts';
const TEXT_MODEL_DEFAULT = 'gemini-3.1-flash-lite';
const AZURE_VOICES = { female: 'ar-EG-SalmaNeural', male: 'ar-EG-ShakirNeural' };

// Groq / Canopy Labs Orpheus Arabic: Gulf accent, generous free tier, ~1.2s for a
// short reply. Six voices, so each agent keeps a stable voice of its own.
const GROQ_TTS_URL = 'https://api.groq.com/openai/v1/audio/speech';
const GROQ_TTS_MODEL = 'canopylabs/orpheus-arabic-saudi';
const GROQ_VOICES = {
  female: ['aisha', 'noura', 'lulwa'],
  male: ['abdullah', 'fahad', 'sultan']
};
const groqQuota = { until: 0, reason: null };

function groqBlocked() {
  return Date.now() < groqQuota.until;
}

function blockGroq(ms, reason) {
  groqQuota.until = Date.now() + Math.max(15000, Math.min(ms, 6 * 3600 * 1000));
  groqQuota.reason = reason;
}

/** Same agent voice id always maps to the same Groq voice, inside its gender list. */
function groqVoice(voice, gender) {
  const list = GROQ_VOICES[gender] || GROQ_VOICES.female;
  const id = String(voice || '');
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 100003;
  return list[h % list.length];
}

// Native Egyptian Arabic voices from the Gemini extended voice library.
const EGYPTIAN_VOICES = {
  female: 'ar-eg-assistant-1',
  male: 'ar-eg-assistant-11'
};

// Gemini prebuilt voices, kept for agents saved before the Egyptian voices.
const PREBUILT_VOICES = {
  female: ['Kore', 'Leda', 'Aoede', 'Zephyr'],
  male: ['Puck', 'Charon', 'Fenrir', 'Orus']
};

const startedAt = Date.now();

/* ------------------------------------------------------------------ helpers */

function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-TTS-Provider, X-TTS-Cache',
    'Access-Control-Max-Age': '86400'
  };
}

function json(body, status, env) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(env) }
  });
}

function audioResponse(bytes, type, provider, cached, env) {
  return new Response(bytes, {
    headers: {
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=604800',
      'X-TTS-Provider': provider,
      'X-TTS-Cache': cached ? 'hit' : 'miss',
      ...cors(env)
    }
  });
}

/* ------------------------------------------------------------- audio cache */

const CACHE_MAX = 300;
const ttsCache = new Map();

function cacheGet(key) {
  const hit = ttsCache.get(key);
  if (!hit) return null;
  // refresh LRU position
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function cacheSet(key, entry) {
  ttsCache.set(key, entry);
  while (ttsCache.size > CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    ttsCache.delete(oldest);
  }
}

/* ------------------------------------------------------------ gemini quota */

const quota = { until: 0, reason: '' };

function quotaBlocked() {
  return Date.now() < quota.until;
}

function blockQuota(ms, reason) {
  quota.until = Date.now() + Math.max(15000, Math.min(ms, 6 * 3600 * 1000));
  quota.reason = reason;
}

/** "Please retry in 13h49m2.4s" -> ms. Falls back to 60s. */
function parseRetry(text) {
  const m = /retry in ([0-9hms.]+)/i.exec(text || '');
  if (!m) return 60000;
  let ms = 0;
  const h = /([0-9.]+)h/.exec(m[1]);
  const min = /([0-9.]+)m(?!s)/.exec(m[1]);
  const s = /([0-9.]+)s/.exec(m[1]);
  if (h) ms += parseFloat(h[1]) * 3600000;
  if (min) ms += parseFloat(min[1]) * 60000;
  if (s) ms += parseFloat(s[1]) * 1000;
  return ms || 60000;
}

/* ------------------------------------------------------------------ prompts */

function personaPrompt(body) {
  const facts = (body.facts || []).map((f) => '- ' + (f.text || f)).join('\n') || '- (nothing saved yet)';
  let stamp = new Date().toISOString();
  try {
    stamp = new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true
    }).format(new Date());
  } catch (e) { /* keep the ISO fallback */ }
  return [
    `أنت ${body.agentName || 'مساعد'}، ${body.role || 'مساعد شخصي'} جوه تطبيق على موبايل ${body.userName || 'المستخدم'}. أنت واقفة في مكتبك قدام شاشة كمبيوتر بتعرض المهمة اللي بتشتغلي عليها.`,
    `أسلوبك: ${body.tone || 'ودود'}، بالمصري، ردود قصيرة (سطرين لثلاثة) لأنها بتتقال بصوت.`,
    `التاريخ والوقت دلوقتي (توقيت القاهرة): ${stamp}.`,
    'ممنوع أي محتوى جنسي أو مخل. لو الطلب كده ارفض بلطف وارجع للمفيد.',
    'لو مش متأكد من معلومة قول إنك مش متأكد بدل ما تخترع.',
    'ممنوع تقول إنك بصيت في تقويم أحمد أو إيميله أو ملفاته — إنت مش متوصل بيهم. لو محتاج معلومة، اسأله عنها.',
    'لو طلب منك حاجة بره التطبيق (تفتح تطبيق تاني، تتصلي، تشغلي جهاز في البيت) قولي بصراحة إن ده مش في إيدك، وبعدها اقترحي أقرب حاجة تقدري تعمليها. لو طلب منك تفتحي الكمبيوتر اللي وراكي، ده الكمبيوتر اللي قدامك فعلًا وشاشته بتعرض شغلك، فقولي كده على طبيعتك.',
    'متحطش إيموجي ولا رموز، ولا تكتب حاجة زي (يضحك) لأن الكلام بيتحول لصوت.',
    '',
    'حاجات متخزنة عن المستخدم:',
    facts
  ].join('\n');
}

/* --------------------------------------------------------------------- chat */

// A provider that just failed is skipped for a while, so one dead free tier
// does not add a timeout to every single message.
const chatCooldown = new Map();

function cooling(id) {
  const until = chatCooldown.get(id) || 0;
  return Date.now() < until;
}

function coolDown(id, ms) {
  chatCooldown.set(id, Date.now() + Math.max(30000, Math.min(ms || 60000, 30 * 60000)));
}

/** OpenAI-shaped free providers, highest free limits first, only if a key is set. */
function openAiProviders(env) {
  const list = [];
  if (env.GROQ_API_KEY) list.push({ id: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: env.GROQ_API_KEY, model: env.GROQ_MODEL || 'llama-3.3-70b-versatile' });
  if (env.CEREBRAS_API_KEY) list.push({ id: 'cerebras', url: 'https://api.cerebras.ai/v1/chat/completions', key: env.CEREBRAS_API_KEY, model: env.CEREBRAS_MODEL || 'llama-3.3-70b' });
  if (env.OPENROUTER_API_KEY) list.push({ id: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions', key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free' });
  if (env.GITHUB_MODELS_TOKEN) list.push({ id: 'github-models', url: 'https://models.github.ai/inference/chat/completions', key: env.GITHUB_MODELS_TOKEN, model: env.GITHUB_MODELS_MODEL || 'gpt-4o-mini' });
  return list;
}

async function chatOpenAi(p, system, history, message) {
  const res = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({
      model: p.model,
      temperature: 0.85,
      max_tokens: 400,
      messages: [{ role: 'system', content: system }, ...history.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: message }]
    })
  });
  if (!res.ok) {
    const detail = await res.text();
    return { error: p.id + '_' + res.status, retryMs: parseRetry(detail), detail: detail.slice(0, 200) };
  }
  const data = await res.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) return { error: p.id + '_empty' };
  return { text: String(text).trim(), engine: p.id + ':' + p.model };
}

async function chatGemini(model, system, history, message, env) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [...history.map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] })), { role: 'user', parts: [{ text: message }] }],
      generationConfig: { temperature: 0.85, maxOutputTokens: 400, thinkingConfig: { thinkingBudget: 0 } }
    })
  });
  if (!res.ok) {
    const detail = await res.text();
    return { error: 'gemini_' + res.status, retryMs: parseRetry(detail), detail: detail.slice(0, 200) };
  }
  const data = await res.json();
  const text = (data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts || []).map((p) => p.text || '').join('').trim();
  if (!text) return { error: 'gemini_empty' };
  return { text, engine: 'gemini:' + model };
}

async function handleChat(body, env) {
  const system = personaPrompt(body);
  const history = (body.history || []).slice(-10).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', text: m.text }));
  const errors = [];

  // 1) OpenHands, when configured.
  if (env.OPENHANDS_API_KEY && !cooling('openhands')) {
    try {
      const res = await fetch('https://app.all-hands.dev/api/v1/app-conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENHANDS_API_KEY}` },
        body: JSON.stringify({
          initial_message: { content: [{ type: 'text', text: `${system}\n\n---\n${body.message}` }] }
        })
      });
      if (res.ok) {
        const data = await res.json();
        const direct = data.reply || data.answer;
        if (direct) return { text: direct, engine: 'openhands' };
        const id = data.app_conversation_id || data.id;
        if (id) return { text: null, engine: 'openhands', conversationId: id, link: `https://app.all-hands.dev/conversations/${id}` };
      } else {
        coolDown('openhands', 60000);
      }
    } catch (e) { coolDown('openhands', 60000); }
  }

  // 2) Free OpenAI-compatible providers, in the order their free tier allows.
  for (const p of openAiProviders(env)) {
    if (cooling(p.id)) continue;
    try {
      const r = await chatOpenAi(p, system, history, body.message);
      if (r.text) return { text: r.text, engine: r.engine };
      errors.push(r.error);
      if (r.retryMs) coolDown(p.id, r.retryMs);
    } catch (e) {
      errors.push(p.id + '_network');
      coolDown(p.id, 60000);
    }
  }

  // 3) Gemini text: flash-lite has the widest free daily allowance, then the
  //    higher-quality model as the last resort.
  if (env.GEMINI_API_KEY) {
    const chain = [env.CHAT_MODEL || TEXT_MODEL_DEFAULT];
    for (const m of ['gemini-3.1-flash-lite', 'gemini-3.8-flash']) if (!chain.includes(m)) chain.push(m);
    for (const model of chain) {
      if (cooling('gemini:' + model)) continue;
      try {
        const r = await chatGemini(model, system, history, body.message, env);
        if (r.text) return { text: r.text, engine: r.engine };
        errors.push(r.error);
        if (r.retryMs) coolDown('gemini:' + model, r.retryMs);
      } catch (e) {
        errors.push('gemini_network');
        coolDown('gemini:' + model, 60000);
      }
    }
  }

  return { text: null, engine: 'none', error: 'no_model_available', detail: errors.slice(0, 4) };
}

/* ---------------------------------------------------------------------- tts */

function pcmToWav(pcmBytes, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBytes.length;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset, s) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Uint8Array(buffer);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isWav(bytes) {
  return bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
}

/** Gemini TTS. Returns {bytes,type} or {error,status,retryMs}. */
async function geminiTts(text, voice, style, env) {
  const model = env.TTS_MODEL || TTS_MODEL_DEFAULT;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;
  const spoken = style ? text : text;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: spoken }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    })
  });
  if (!res.ok) {
    const detail = await res.text();
    return { error: 'tts_' + res.status, status: res.status, retryMs: parseRetry(detail), detail: detail.slice(0, 300) };
  }
  const data = await res.json();
  const part = data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts && data.candidates[0].content.parts[0];
  const inline = part && (part.inlineData || part.inline_data);
  if (!inline || !inline.data) return { error: 'tts_empty', status: 502 };
  const bytes = base64ToBytes(inline.data);
  const mime = (inline.mimeType || inline.mime_type || '').toLowerCase();
  if (isWav(bytes)) return { bytes, type: 'audio/wav' };
  if (mime.includes('wav')) return { bytes, type: 'audio/wav' };
  return { bytes: pcmToWav(bytes, 24000), type: 'audio/wav' };
}

/** Groq Orpheus Arabic TTS. Returns {bytes,type} or {error,status}. */
async function groqTts(text, voice, gender, env) {
  const res = await fetch(GROQ_TTS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: env.GROQ_TTS_MODEL || GROQ_TTS_MODEL,
      input: text,
      voice: groqVoice(voice, gender),
      response_format: 'wav'
    })
  });
  if (!res.ok) {
    const detail = await res.text();
    return { error: 'groq_tts_' + res.status, status: res.status, detail: detail.slice(0, 300), retryMs: parseRetry(detail) };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) return { error: 'groq_tts_empty', status: 502 };
  return { bytes, type: isWav(bytes) ? 'audio/wav' : 'audio/mpeg' };
}

async function azureTts(text, gender, env) {
  const voice = AZURE_VOICES[gender] || AZURE_VOICES.female;
  const ssml = `<speak version='1.0' xml:lang='ar-EG'><voice xml:lang='ar-EG' name='${voice}'>`
    + String(text).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
    + `</voice></speak>`;
  const res = await fetch(`https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3'
    },
    body: ssml
  });
  if (!res.ok) return { error: 'azure_tts_' + res.status, status: 502 };
  return { bytes: new Uint8Array(await res.arrayBuffer()), type: 'audio/mpeg' };
}

/** Free fallback: Google translate's Arabic voice. No key, ~250ms, MSA accent. */
function chunkText(text, max = 170) {
  const parts = String(text).replace(/\s+/g, ' ').match(/[^.!؟?،,]+[.!؟?،,]?/g) || [String(text)];
  const out = [];
  let cur = '';
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if ((cur + ' ' + p).trim().length <= max) cur = (cur ? cur + ' ' : '') + p;
    else {
      if (cur) out.push(cur);
      if (p.length <= max) cur = p;
      else {
        let rest = p;
        while (rest.length > max) { out.push(rest.slice(0, max)); rest = rest.slice(max); }
        cur = rest;
      }
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [String(text).slice(0, max)];
}

async function translateTts(text) {
  const chunks = chunkText(text);
  const buffers = [];
  for (const chunk of chunks) {
    const q = encodeURIComponent(chunk);
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=ar&ttsspeed=1&q=${q}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Referer': 'https://translate.google.com/'
      }
    });
    if (!res.ok) return { error: 'free_tts_' + res.status, status: 502 };
    buffers.push(new Uint8Array(await res.arrayBuffer()));
  }
  const total = buffers.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const b of buffers) { out.set(b, at); at += b.length; }
  return { bytes: out, type: 'audio/mpeg' };
}

/** Strip anything a voice should not read out: markdown, emoji, urls, bullets. */
function speechText(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|]/g, ' ')
    .replace(/^\s*[-•·]\s*/gm, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function handleTts(body, env) {
  const text = speechText(body.text).slice(0, 1200);
  if (!text) return json({ error: 'empty_text' }, 400, env);

  const gender = body.gender === 'male' ? 'male' : 'female';
  const voice = body.voice || (gender === 'male' ? EGYPTIAN_VOICES.male : EGYPTIAN_VOICES.female);
  const style = String(body.style || '').slice(0, 120);
  const key = `${voice}|${style}|${text}`;

  const cached = cacheGet(key);
  if (cached) return audioResponse(cached.bytes, cached.type, cached.provider, true, env);

  const errors = [];

  // 1) Groq Orpheus Arabic carries the voice: real neural Arabic, free tier that
  //    does not run out after ten replies the way the Gemini free tier does.
  if (env.TTS_PROVIDER !== 'gemini' && env.TTS_PROVIDER !== 'azure' && env.GROQ_API_KEY && !groqBlocked()) {
    const r = await groqTts(text, voice, gender, env);
    if (r.bytes) {
      cacheSet(key, { bytes: r.bytes, type: r.type, provider: 'groq' });
      return audioResponse(r.bytes, r.type, 'groq', false, env);
    }
    errors.push(r.error);
    if (r.status === 429) blockGroq(r.retryMs || 60000, r.error);
  }

  // 2) Azure, when the owner configured it.
  if (env.TTS_PROVIDER === 'azure' && env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION) {
    const r = await azureTts(text, gender, env);
    if (r.bytes) { cacheSet(key, { bytes: r.bytes, type: r.type, provider: 'azure' }); return audioResponse(r.bytes, r.type, 'azure', false, env); }
    errors.push(r.error);
  }

  // 3) Gemini, the Egyptian-accent tier, while its free quota lasts.
  if (env.GEMINI_API_KEY && !quotaBlocked()) {
    const r = await geminiTts(text, voice, style, env);
    if (r.bytes) {
      cacheSet(key, { bytes: r.bytes, type: r.type, provider: 'gemini' });
      return audioResponse(r.bytes, r.type, 'gemini', false, env);
    }
    errors.push(r.error);
    if (r.status === 429 || r.status === 503) blockQuota(r.retryMs || 60000, r.error);
  }

  // 4) Free fallback so the agent always has a server voice.
  const r = await translateTts(text);
  if (r.bytes) {
    cacheSet(key, { bytes: r.bytes, type: r.type, provider: 'free' });
    return audioResponse(r.bytes, r.type, 'free', false, env);
  }
  errors.push(r.error);
  return json({ error: 'tts_failed', errors }, 502, env);
}

/* ---------------------------------------------------------------------- stt */

async function handleStt(request, env) {
  if (!env.GEMINI_API_KEY) return json({ error: 'stt_not_configured' }, 503, env);
  const form = await request.formData();
  const file = form.get('audio');
  if (!file) return json({ error: 'no_audio' }, 400, env);
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
  const b64 = btoa(binary);
  const mime = file.type || 'audio/webm';
  const model = env.STT_MODEL || TEXT_MODEL_DEFAULT;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: 'اكتب اللي بيتقال في التسجيل ده بالحرف بالمصري، من غير أي كلام زيادة. لو مفيش كلام رجّع سلسلة فاضية.' },
          { inlineData: { mimeType: mime, data: b64 } }
        ]
      }]
    })
  });
  if (!res.ok) return json({ error: 'stt_failed', status: res.status }, 502, env);
  const data = await res.json();
  const text = (data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts || []).map((p) => p.text || '').join('').trim();
  return json({ text }, 200, env);
}

/* ------------------------------------------------------------------- screen */

// The monitor in the scene is a real screen, not a picture: a question goes to
// the server, the server searches the web and hands back what to draw on it.
const screenCache = new Map();          // query -> {at, payload}
const SCREEN_TTL = 10 * 60 * 1000;

function unescapeHtml(html) {
  return String(html)
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&#x2F;/g, '/');
}

function stripTags(html) {
  return unescapeHtml(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** One search request, with a hard deadline so a silent engine cannot hang us. */
async function fetchWithTimeout(url, opts = {}, ms = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

const SEARCH_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
// Wikimedia rejects a generic browser string with a 429; it wants a real identity.
const WIKI_UA = '3d-agents/1.0 (https://melsofany.github.io/3d-agents; info@alkhedivi.com)';

/** DuckDuckGo's plain HTML endpoint: no key, no quota, real results. */
async function ddgHtml(query, env) {
  const res = await fetchWithTimeout('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query) + '&kl=eg-ar', {
    headers: { 'User-Agent': SEARCH_UA, 'Accept-Language': 'ar,en;q=0.8' }
  });
  if (!res.ok) return { error: 'ddg_' + res.status };
  const html = await res.text();
  const results = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snipRe = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets = [];
  let m;
  while ((m = snipRe.exec(html)) && snippets.length < 12) snippets.push(stripTags(m[1]));
  let i = 0;
  while ((m = linkRe.exec(html)) && results.length < 6) {
    let href = unescapeHtml(m[1]);
    const wrapped = /uddg=([^&]+)/.exec(href);
    if (wrapped) href = decodeURIComponent(wrapped[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    const title = stripTags(m[2]);
    if (!title || !/^https?:/.test(href)) continue;
    let domain = '';
    try { domain = new URL(href).hostname.replace(/^www\./, ''); } catch (e) { domain = ''; }
    results.push({ title, url: href, domain, snippet: snippets[i] || '' });
    i++;
  }
  return results.length ? { results, engine: 'duckduckgo' } : { error: 'ddg_empty' };
}

/** Lite endpoint as a second shot when the HTML page comes back empty. */
async function ddgLite(query) {
  const res = await fetchWithTimeout('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(query), {
    headers: { 'User-Agent': SEARCH_UA, 'Accept-Language': 'ar,en;q=0.8' }
  });
  if (!res.ok) return { error: 'ddg_lite_' + res.status };
  const html = await res.text();
  const results = [];
  const linkRe = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snipRe = /<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
  const snippets = [];
  let m;
  while ((m = snipRe.exec(html)) && snippets.length < 12) snippets.push(stripTags(m[1]));
  let i = 0;
  while ((m = linkRe.exec(html)) && results.length < 6) {
    let href = unescapeHtml(m[1]);
    const wrapped = /uddg=([^&]+)/.exec(href);
    if (wrapped) href = decodeURIComponent(wrapped[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    const title = stripTags(m[2]);
    if (!title || !/^https?:/.test(href)) continue;
    let domain = '';
    try { domain = new URL(href).hostname.replace(/^www\./, ''); } catch (e) { domain = ''; }
    results.push({ title, url: href, domain, snippet: snippets[i] || '' });
    i++;
  }
  return results.length ? { results, engine: 'duckduckgo-lite' } : { error: 'ddg_lite_empty' };
}

/** Generic RSS parser: both Bing and Google News hand back real results as RSS. */
function parseRss(xml, limit = 6) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && items.length < limit) {
    const body = m[1];
    const title = /<title>([\s\S]*?)<\/title>/.exec(body);
    const link = /<link>([\s\S]*?)<\/link>/.exec(body);
    const desc = /<description>([\s\S]*?)<\/description>/.exec(body);
    const url = link ? unescapeHtml(link[1]).trim() : '';
    if (!url || !/^https?:/.test(url)) continue;
    let domain = '';
    try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { domain = ''; }
    const snippet = desc ? stripTags(desc[1].replace(/<!\[CDATA\[|\]\]>/g, '')).slice(0, 220) : '';
    items.push({ title: stripTags((title ? title[1] : url).replace(/<!\[CDATA\[|\]\]>/g, '')).slice(0, 140), url, domain, snippet });
  }
  return items;
}

/** Bing's RSS output: real web results, no key, and it answers datacenter IPs. */
async function bingRss(query) {
  const res = await fetchWithTimeout('https://www.bing.com/search?q=' + encodeURIComponent(query) + '&format=rss&count=10', {
    headers: { 'User-Agent': SEARCH_UA }
  });
  if (!res.ok) return { error: 'bing_' + res.status };
  const results = parseRss(await res.text());
  if (!results.length) return { error: 'bing_empty' };
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const relevant = !words.length || results.some((r) => {
    const hay = (r.title + ' ' + r.snippet + ' ' + r.url).toLowerCase();
    return words.some((w) => hay.includes(w));
  });
  return relevant ? { results, engine: 'bing' } : { error: 'bing_offtopic' };
}

/** Google News RSS: for an Egyptian Arabic question this returns Arabic sources. */
async function googleNewsRss(query) {
  const res = await fetchWithTimeout('https://news.google.com/rss/search?q=' + encodeURIComponent(query) + '&hl=ar&gl=EG&ceid=EG:ar', {
    headers: { 'User-Agent': SEARCH_UA }
  });
  if (!res.ok) return { error: 'gnews_' + res.status };
  const results = parseRss(await res.text());
  return results.length ? { results, engine: 'google-news' } : { error: 'gnews_empty' };
}

/**
 * Last engine: Gemini with Google search grounding. It answers in Egyptian Arabic
 * and hands back the real pages it used, so the screen still shows live sources.
 */
async function geminiGrounded(query, env) {
  if (!env.GEMINI_API_KEY) return { error: 'no_gemini_key' };
  const model = env.SEARCH_MODEL || 'gemini-3.1-flash-lite';
  const res = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `ابحث في الويب وأجب باختصار شديد بالعربي المصري (٣ سطور كتير) عن: ${query}` }] }],
      tools: [{ google_search: {} }]
    })
  }, 12000);
  if (!res.ok) return { error: 'gemini_search_' + res.status };
  const data = await res.json();
  const cand = data.candidates && data.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const answer = parts.map((p) => p.text || '').join(' ').replace(/\s+/g, ' ').trim();
  const chunks = (cand && cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
  const results = [];
  if (answer) {
    results.push({ title: 'خلاصة البحث', url: '', domain: 'google', snippet: answer.slice(0, 220) });
  }
  for (const ch of chunks) {
    const web = ch.web || {};
    if (!web.uri) continue;
    let domain = '';
    try { domain = new URL(web.uri).hostname.replace(/^www\./, ''); } catch (e) { domain = ''; }
    results.push({ title: String(web.title || web.uri).slice(0, 140), url: web.uri, domain, snippet: '' });
    if (results.length >= 6) break;
  }
  return results.length ? { results, engine: 'gemini-google' } : { error: 'gemini_search_empty' };
}

/** Wikipedia's API: always reachable, real content, good for facts and places. */
async function wikipediaSearch(query) {
  const res = await fetchWithTimeout('https://ar.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(query) + '&format=json&srlimit=5&origin=*', {
    headers: { 'User-Agent': WIKI_UA }
  });
  if (!res.ok) return { error: 'wiki_' + res.status };
  const data = await res.json();
  const hits = (data.query && data.query.search) || [];
  const results = hits.map((h) => ({
    title: h.title,
    url: 'https://ar.wikipedia.org/wiki/' + encodeURIComponent(h.title.replace(/ /g, '_')),
    domain: 'ar.wikipedia.org',
    snippet: stripTags(h.snippet || '')
  }));
  return results.length ? { results, engine: 'wikipedia' } : { error: 'wiki_empty' };
}

/** Jina's reader fetches a search page from its own IPs, which bypasses our block. */
async function jinaSearch(query) {
  const target = 'https://www.bing.com/search?q=' + encodeURIComponent(query);
  const res = await fetchWithTimeout('https://r.jina.ai/' + target, {
    headers: { 'User-Agent': SEARCH_UA, 'x-return-format': 'markdown' }
  }, 12000);
  if (!res.ok) return { error: 'jina_' + res.status };
  const text = await res.text();
  const results = [];
  const re = /\[([^\]\n]{8,140})\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(text)) && results.length < 6) {
    const url = m[2];
    if (/bing\.com|microsoft\.com|go\.microsoft/.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    let domain = '';
    try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { domain = ''; }
    results.push({ title: m[1].trim(), url, domain, snippet: '' });
  }
  return results.length ? { results, engine: 'jina-bing' } : { error: 'jina_empty' };
}

async function handleScreen(request, url, env) {
  const t0 = Date.now();
  let query = '';
  if (request.method === 'GET') query = url.searchParams.get('q') || '';
  else {
    const body = await request.json().catch(() => ({}));
    query = body.query || '';
  }
  query = String(query).replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!query) {
    return json({ state: 'ok', query: '', engine: 'none', results: [], note: 'قوللي أدور على إيه', ms: 0 }, 200, env);
  }
  // This public PWA endpoint is for one live search, not unauthenticated diagnostics.
  const cached = screenCache.get(query.toLowerCase());
  if (cached && Date.now() - cached.at < SCREEN_TTL) {
    return json({ ...cached.payload, cached: true, ms: Date.now() - t0 }, 200, env);
  }

  // engines in order: whichever answers first wins, and a dead one costs 6s at most
  let out = { error: 'no_engine' };
  const tried = [];
  // an Arabic question goes to Arabic sources first, then the general engines
  const arabic = /[\u0600-\u06FF]/.test(query);
  // wikipedia answers this host in ~150ms, so it leads; the rest are slow or blocked
  const chain = arabic
    ? [wikipediaSearch, googleNewsRss, bingRss, jinaSearch, ddgHtml, geminiGrounded]
    : [bingRss, wikipediaSearch, jinaSearch, googleNewsRss, ddgHtml, geminiGrounded];
  for (const engine of chain) {
    try {
      out = await engine(query, env);
    } catch (e) {
      out = { error: 'threw:' + (e && e.message ? e.message.slice(0, 60) : 'unknown') };
    }
    tried.push((out.engine || '') + ':' + (out.error || 'ok'));
    if (!out.error) break;
  }
  if (out.error) {
    return json({ state: 'error', query, engine: 'none', error: out.error, tried, results: [], ms: Date.now() - t0 }, 200, env);
  }
  const payload = {
    state: 'ok',
    query,
    engine: out.engine,
    count: out.results.length,
    results: out.results.map((r) => ({
      title: r.title.slice(0, 140),
      url: r.url.slice(0, 300),
      domain: r.domain,
      snippet: r.snippet.slice(0, 220)
    })),
    fetchedAt: new Date().toISOString()
  };
  screenCache.set(query.toLowerCase(), { at: Date.now(), payload });
  if (screenCache.size > 200) {
    const oldest = [...screenCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
    for (const [k] of oldest) screenCache.delete(k);
  }
  return json({ ...payload, tried, ms: Date.now() - t0 }, 200, env);
}

/* ----------------------------------------------------------------- activity */

// What the agent is doing right now, in enough detail to draw it on the monitor:
// an email being written, a platform being filled, a file of code being edited.
const activities = new Map();

function cleanMeta(meta) {
  const out = {};
  if (!meta || typeof meta !== 'object') return out;
  for (const k of ['from', 'to', 'subject', 'url', 'site', 'commit', 'branch', 'status', 'file']) {
    if (meta[k] != null) out[k] = String(meta[k]).slice(0, 160);
  }
  return out;
}

async function handleActivity(request, url, env) {
  if (request.method === 'GET') {
    const agentId = url.searchParams.get('agentId') || 'all';
    if (agentId === 'all') {
      const all = {};
      for (const [id, a] of activities) all[id] = a;
      return json({ activities: all }, 200, env);
    }
    return json({ activity: activities.get(agentId) || null }, 200, env);
  }
  const body = await request.json().catch(() => ({}));
  const agentId = String(body.agentId || '').slice(0, 64);
  if (!agentId) return json({ error: 'agentId_required' }, 400, env);
  const kind = ['email', 'platform', 'code', 'task'].includes(body.kind) ? body.kind : 'task';
  const activity = {
    agentId,
    kind,
    title: String(body.title || '').slice(0, 120),
    subtitle: String(body.subtitle || '').slice(0, 140),
    detail: String(body.detail || '').slice(0, 600),
    lines: Array.isArray(body.lines) ? body.lines.slice(0, 9).map((l) => String(l).slice(0, 90)) : [],
    meta: cleanMeta(body.meta),
    at: Date.now()
  };
  activities.set(agentId, activity);
  return json({ ok: true, activity }, 200, env);
}

/* --------------------------------------------------------------------- task */

// What each agent is working on right now. The 3D monitor reads this.
const tasks = new Map();

function taskFor(agentId) {
  return tasks.get(agentId) || { agentId, title: '', status: 'ready', detail: '', progress: 0, updatedAt: 0 };
}

async function handleTask(request, url, env) {
  if (request.method === 'GET') {
    const agentId = url.searchParams.get('agentId') || 'all';
    if (agentId === 'all') {
      const all = {};
      for (const [id, t] of tasks) all[id] = t;
      return json({ tasks: all }, 200, env);
    }
    return json({ task: taskFor(agentId) }, 200, env);
  }
  const body = await request.json();
  const agentId = String(body.agentId || '').slice(0, 64);
  if (!agentId) return json({ error: 'agentId_required' }, 400, env);
  const prev = taskFor(agentId);
  const task = {
    agentId,
    title: String(body.title ?? prev.title).slice(0, 120),
    status: ['ready', 'working', 'done', 'blocked'].includes(body.status) ? body.status : prev.status,
    detail: String(body.detail ?? prev.detail).slice(0, 240),
    progress: Math.max(0, Math.min(100, Number(body.progress ?? prev.progress) || 0)),
    updatedAt: Date.now()
  };
  tasks.set(agentId, task);
  return json({ task }, 200, env);
}

/* -------------------------------------------------------------------- route */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    const url = new URL(request.url);
    const t0 = Date.now();
    try {
      let out;
      if (url.pathname === '/health') {
        out = json({
          ok: true,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          ttsProvider: (env.TTS_PROVIDER === 'gemini' || env.TTS_PROVIDER === 'azure') ? env.TTS_PROVIDER : 'groq',
          ttsChain: [
            ...(env.TTS_PROVIDER !== 'gemini' && env.TTS_PROVIDER !== 'azure' && env.GROQ_API_KEY ? ['groq'] : []),
            ...(env.GEMINI_API_KEY ? ['gemini'] : []),
            'free'
          ],
          tts: !!(env.GROQ_API_KEY || env.GEMINI_API_KEY),
          ttsModel: env.TTS_PROVIDER === 'azure' ? 'azure-neural' : (env.GROQ_API_KEY ? (env.GROQ_TTS_MODEL || GROQ_TTS_MODEL) : (env.TTS_MODEL || TTS_MODEL_DEFAULT)),
          groqTts: !!env.GROQ_API_KEY,
          groqQuotaBlockedUntil: groqBlocked() ? new Date(groqQuota.until).toISOString() : null,
          chatModel: env.CHAT_MODEL || TEXT_MODEL_DEFAULT,
          chat: !!(env.GEMINI_API_KEY || env.OPENHANDS_API_KEY),
          chatProviders: [
            ...openAiProviders(env).map((p) => p.id),
            ...(env.GEMINI_API_KEY ? ['gemini:' + (env.CHAT_MODEL || TEXT_MODEL_DEFAULT), 'gemini:gemini-3.8-flash'] : [])
          ],
          chatCooling: [...chatCooldown.entries()].filter(([, until]) => Date.now() < until).map(([id]) => id),
          freeTtsFallback: true,
          screenSearch: true,
          activityFeed: true,
          geminiQuotaBlockedUntil: quotaBlocked() ? new Date(quota.until).toISOString() : null,
          geminiQuotaReason: quota.reason || null,
          cacheEntries: ttsCache.size,
          tasks: tasks.size
        }, 200, env);
      } else if (url.pathname === '/activity') {
        out = await handleActivity(request, url, env);
      } else if (url.pathname === '/screen') {
        out = await handleScreen(request, url, env);
      } else if (url.pathname === '/task') {
        out = await handleTask(request, url, env);
      } else if (request.method !== 'POST') {
        out = json({ error: 'method_not_allowed' }, 405, env);
      } else if (url.pathname === '/chat') {
        out = json(await handleChat(await request.json(), env), 200, env);
      } else if (url.pathname === '/tts') {
        out = await handleTts(await request.json(), env);
      } else if (url.pathname === '/stt') {
        out = await handleStt(request, env);
      } else {
        out = json({ error: 'not_found' }, 404, env);
      }
      return out;
    } catch (e) {
      return json({ error: 'server_error', message: String(e && e.message || e) }, 500, env);
    } finally {
      const ms = Date.now() - t0;
      if (ms > 1500) console.log(`slow ${request.method} ${url.pathname} ${ms}ms`);
    }
  }
};
