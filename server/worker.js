/**
 * Agent backend (Cloudflare Worker, no framework, no build step).
 *
 * Why this exists: the app on GitHub Pages is public, so no key can live in it.
 * This worker holds the keys as environment secrets and answers three routes.
 *
 *   POST /chat   { agentId, agentName, role, tone, userName, facts[], history[], message }
 *                -> { text }
 *   POST /tts    { text, voice, lang }
 *                -> audio/wav (binary)
 *   POST /stt    multipart form field "audio" (ogg/webm/m4a)
 *                -> { text }
 *
 * Secrets (wrangler secret put …):
 *   GEMINI_API_KEY      Google AI Studio key, used for TTS (Egyptian Arabic)
 *   OPENHANDS_API_KEY   optional, used for /chat when set
 *   ALLOWED_ORIGIN      e.g. https://melsofany.github.io
 */

const GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
// Azure AI Speech has real ar-EG voices (one female, one male) and 0.5M free
// neural characters a month on F0. Set TTS_PROVIDER=azure to use it.
const AZURE_VOICES = { female: 'ar-EG-SalmaNeural', male: 'ar-EG-ShakirNeural' };
const GEMINI_TEXT_MODEL = 'gemini-3.5-flash-lite';
const OPENHANDS_BASE = 'https://app.all-hands.dev/api';

// Distinct voice per agent. Gemini prebuilt voices; Kore/Leda read Arabic
// female, Puck/Charon read male. The app sends the agent's own voice name.
const DEFAULT_VOICES = {
  female: ['Kore', 'Leda', 'Aoede', 'Zephyr'],
  male: ['Puck', 'Charon', 'Fenrir', 'Orus']
};

function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
  };
}

function json(body, status, env) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(env) }
  });
}

/* ------------------------------------------------------------------ prompts */

function personaPrompt(body) {
  const facts = (body.facts || []).map((f) => '- ' + (f.text || f)).join('\n') || '- (nothing saved yet)';
  return [
    `أنت ${body.agentName || 'مساعد'}، ${body.role || 'مساعد شخصي'} على موبايل ${body.userName || 'المستخدم'}.`,
    `أسلوبك: ${body.tone || 'ودود'}، بالمصري، ردود قصيرة (سطرين لثلاثة) لأنها بتتقال بصوت.`,
    'ممنوع أي محتوى جنسي أو مخل. لو الطلب كده ارفض بلطف وارجع للمفيد.',
    'لو مش متأكد من معلومة قول إنك مش متأكد بدل ما تخترع.',
    '',
    'حاجات متخزنة عن المستخدم:',
    facts
  ].join('\n');
}

/* --------------------------------------------------------------------- chat */

async function handleChat(body, env) {
  const system = personaPrompt(body);
  const history = (body.history || []).slice(-8).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.text }]
  }));

  // 1) OpenHands, when configured: a conversation per agent, same system prompt.
  if (env.OPENHANDS_API_KEY) {
    try {
      const res = await fetch(`${OPENHANDS_BASE}/v1/app-conversations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENHANDS_API_KEY}` },
        body: JSON.stringify({
          initial_message: { content: [{ type: 'text', text: `${system}\n\n---\n${body.message}` }] }
        })
      });
      if (res.ok) {
        const data = await res.json();
        const id = data.app_conversation_id || data.id;
        const direct = data.reply || data.answer;
        if (direct) return { text: direct, engine: 'openhands' };
        if (id) return { text: null, engine: 'openhands', conversationId: id, link: `https://app.all-hands.dev/conversations/${id}` };
      }
    } catch (e) { /* fall through to Gemini */ }
  }

  // 2) Gemini text, same key as TTS.
  if (env.GEMINI_API_KEY) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [...history, { role: 'user', parts: [{ text: body.message }] }],
        generationConfig: { temperature: 0.8, maxOutputTokens: 220 }
      })
    });
    if (res.ok) {
      const data = await res.json();
      const text = (data.candidates && data.candidates[0] && data.candidates[0].content &&
        data.candidates[0].content.parts || []).map((p) => p.text || '').join('').trim();
      if (text) return { text, engine: 'gemini' };
    }
  }

  return { text: null, engine: 'none', error: 'no_model_configured' };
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

async function azureTts(body, env) {
  const voice = AZURE_VOICES[body.gender] || body.voice || AZURE_VOICES.female;
  const ssml = `<speak version='1.0' xml:lang='ar-EG'><voice xml:lang='ar-EG' name='${voice}'>`
    + String(body.text).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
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
  if (!res.ok) return json({ error: 'azure_tts_failed', status: res.status }, 502, env);
  return new Response(await res.arrayBuffer(), {
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', ...cors(env) }
  });
}

async function handleTts(body, env) {
  if (env.TTS_PROVIDER === 'azure') {
    if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) return json({ error: 'tts_not_configured' }, 503, env);
    return azureTts(body, env);
  }
  if (!env.GEMINI_API_KEY) return json({ error: 'tts_not_configured' }, 503, env);
  const voice = body.voice || DEFAULT_VOICES.female[0];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: body.text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    })
  });
  if (!res.ok) {
    const detail = await res.text();
    return json({ error: 'tts_failed', status: res.status, detail: detail.slice(0, 400) }, 502, env);
  }
  const data = await res.json();
  const part = data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts && data.candidates[0].content.parts[0];
  const inline = part && (part.inlineData || part.inline_data);
  if (!inline || !inline.data) return json({ error: 'tts_empty' }, 502, env);
  const rate = 24000;
  const wav = pcmToWav(base64ToBytes(inline.data), rate);
  return new Response(wav, {
    headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', ...cors(env) }
  });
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

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`;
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
  if (!res.ok) return json({ error: 'stt_failed' }, 502, env);
  const data = await res.json();
  const text = (data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts || []).map((p) => p.text || '').join('').trim();
  return json({ text }, 200, env);
}

/* -------------------------------------------------------------------- route */

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') return json({
        ok: true,
        ttsProvider: env.TTS_PROVIDER === 'azure' ? 'azure' : 'gemini',
        tts: env.TTS_PROVIDER === 'azure' ? !!(env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION) : !!env.GEMINI_API_KEY,
        chat: !!(env.GEMINI_API_KEY || env.OPENHANDS_API_KEY)
      }, 200, env);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, env);
      if (url.pathname === '/chat') return json(await handleChat(await request.json(), env), 200, env);
      if (url.pathname === '/tts') return handleTts(await request.json(), env);
      if (url.pathname === '/stt') return handleStt(request, env);
      return json({ error: 'not_found' }, 404, env);
    } catch (e) {
      return json({ error: 'server_error', message: String(e && e.message || e) }, 500, env);
    }
  }
};
