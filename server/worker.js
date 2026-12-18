/**
 * Agent backend (Cloudflare Worker shape, also runs on Node via node-server.js).
 *
 * The app on GitHub Pages is public, so no key lives in it. This server holds
 * the environment secrets and answers these routes:
 *
 *   POST /chat   { agentId, agentName, role, tone, userName, facts[], history[], message }
 *                -> { text, engine }
 *   POST /tts    { text, voice, characterId } -> audio/wav from Instinct, or 504
 *                { error: 'tts_pending', clipId } while Instinct renders it
 *   POST /stt    multipart form field "audio" -> { text }
 *   GET  /task?agentId=...   -> { task }   the character's current work
 *   POST /task   { agentId, title, status, detail, progress } -> { task }
 *   /bridge/*    the Instinct mailbox (see bridge.js)
 *   GET  /health -> provider state, store kind, bridge state
 *
 * Voice: there is exactly one source, Instinct's own TTS (Gemini). No other
 * provider is called and there is no fallback. When Instinct has not rendered
 * the line yet the answer is an explicit error, never another voice.
 *
 * Secrets (env vars, never in the repo):
 *   BRIDGE_TOKEN        shared token required on every data route
 *   AUDIO_MODE          instinct (default) | gemini | disabled
 *                       gemini renders speech here in 1-3s with GEMINI_API_KEY
 *   GEMINI_TTS_MODEL    override the speech model (default gemini-2.5-flash-preview-tts)
 *   GEMINI_API_KEY      chat + speech-to-text
 *   OPENHANDS_API_KEY   optional, chat via OpenHands
 *   ALLOWED_ORIGIN      e.g. https://melsofany.github.io
 *   BRIDGE_DB           Cloudflare D1 binding; absent means in-process store
 */

import { cors, json, requireAuth } from './http.js';
import { handleBridge, ttsShim, characterIdFor } from './bridge.js';
import { handleChatViaBridge, handleChatReply } from './chat-bridge.js';
import { memoryStore, d1Store } from './store.js';
import { filterResults } from './relevance.js';

const TEXT_MODEL_DEFAULT = 'gemini-3.1-flash-lite';

/** "Please retry in 13h49m2.4s" -> ms. Falls back to 60s. */
function parseRetry(text) {
  const m = /retry in ([0-9hms.]+)/i.exec(text || '');
  if (!m) return 60000;
  let ms = 0;
  const h = /([0-9.]+)h/.exec(m[1]);
  const min = /([0-9.]+)m(?!s)/.exec(m[1]);
  const sec = /([0-9.]+)s/.exec(m[1]);
  if (h) ms += parseFloat(h[1]) * 3600000;
  if (min) ms += parseFloat(min[1]) * 60000;
  if (sec) ms += parseFloat(sec[1]) * 1000;
  return ms || 60000;
}

const startedAt = Date.now();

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
    // She is a figure in a room with legs and a chair. Denying that is what made
    // her answer 'I cannot move' to 'اقعدي على الكرسي'.
    'إنتِ شخصية ثلاثية الأبعاد واقفة في مكتب حقيقي على الشاشة: بتقعدي على الكرسي وبتقومي وبتتحركي في الغرفة وبتكتبي على الكمبيوتر. ممنوع تقولي «مش قادرة أتحرك» أو «أنا جوه التطبيق» — الأوامر دي بتنفذها الحركة نفسها.',
    'ممنوع أي محتوى جنسي أو مخل. لو الطلب كده ارفض بلطف وارجع للمفيد.',
    'لو مش متأكد من معلومة قول إنك مش متأكد بدل ما تخترع.',
    'ممنوع تقول إنك بصيت في تقويم أحمد أو إيميله أو ملفاته — إنت مش متوصل بيهم. لو محتاج معلومة، اسأله عنها.',
    // 'الخديوي' on its own is HIS company, never the historical khedive. Said here,
    // once, so no search result and no model memory can overwrite it.
    '«الخديوي» أو «شركتنا» أو «شركتي» = شركة الخديوي للمقاولات والتوريدات العمومية (Al Khedive for General Contracting & Supplies)، شركة مقاولات وتوريدات في مرسى مطروح، صاحبها أحمد يوسف، موقعها alkhedivi.com. ممنوع تفهمها كالخديوي إسماعيل أو أي لقب تاريخي.',
    'بيانات ثابتة عن الشركة (استخدمها من غير بحث): السجل التجاري 23719، البطاقة الضريبية 774-415-916، البريد info@alkhedivi.com، العنوان مرسى مطروح.',
    // The company context the person actually works in. Without it the character
    // invents a generic assistant and can describe the company as a broker.
    ...(body.character === 'nour' || /سكرتير/.test(String(body.role || ''))
      ? [
        'أنت سكرتيرة أحمد في شركة الخديوي للمقاولات والتوريدات في مرسى مطروح.',
        'شركة الخديوي مقاولة ومورّدة — ممنوع تصفها إنها وسيط أو سمسار أو مكتب توريد بالعمولة.',
        'ممنوع تختلق أسعار أو مواعيد أو تفاصيل عن الشركة أو عملائها. لو مش عارفة، قولي إنك مش متأكدة واسأليه.',
        'ردودك ٣ أو ٤ جمل قصيرة على الأكثر.'
      ]
      : []),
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
  if (env.GROQ_API_KEY) list.push({ id: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: env.GROQ_API_KEY, model: env.GROQ_MODEL || 'openai/gpt-oss-120b' });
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

/* ------------------------------------------------------------- agent status */

// Who works for Ahmed, in his words. The state comes from the jobs table the
// agents already write to, so this is their real last work and not a guess.
const AGENT_ROSTER = [
  { slug: 'nour', name: 'نور', role: 'سكرتيرة' },
  { slug: 'siraj', name: 'سراج', role: 'توريد ومبيعات' },
  { slug: 'rased', name: 'راصد', role: 'طلبات العملاء' },
  { slug: 'haris', name: 'حارس', role: 'تقنية المعلومات' },
  { slug: 'hazem', name: 'حازم', role: 'موارد بشرية' },
  { slug: 'amin', name: 'أمين', role: 'محاسب' }
];

// Real, dated last work from the memory files, used only until an agent pushes its
// own row. Nothing here is invented: each line is something that actually happened
// and the date is the date it happened.
const AGENT_SEED_NOTES = {
  nour: {
    at: '2026-12-15T06:15:00+02:00',
    title: 'تقرير لينكدإن',
    detail: 'البروفايل والصفحة اتحدّثوا، ٣ دعوات معلقة، وحد الدعوات الشهري خلص'
  },
  siraj: {
    at: '2026-12-15T17:49:00+02:00',
    title: 'Travco CRFQ-2026-004986',
    detail: '٣٩ بند من ٤٨ لسه من غير مورد — مستني قرار أحمد بتوزيعهم عليه'
  }
};

async function agentsStatus(store) {
  let jobs = [];
  try { jobs = store && store.allJobs ? await store.allJobs() : []; } catch (e) { jobs = []; }
  const by = new Map();
  for (const j of jobs) by.set(String(j.character || '').toLowerCase(), j);
  const agents = [];
  for (const a of AGENT_ROSTER) {
    const j = by.get(a.slug) || null;
    let seenAt = 0;
    try { seenAt = store && store.agentSeen ? await store.agentSeen(a.slug) : 0; } catch (e) { seenAt = 0; }
    const seed = AGENT_SEED_NOTES[a.slug] || null;
    const at = j && j.updated_at ? Number(j.updated_at) : (seed ? Date.parse(seed.at) : (seenAt || 0));
    agents.push({
      slug: a.slug,
      name: a.name,
      role: a.role,
      lastActive: at ? new Date(at).toISOString() : null,
      open: j && j.status && j.status !== 'done' && j.status !== 'ready' ? 1 : 0,
      task: j
        ? { title: j.title || '', status: j.status || '', detail: j.detail || '', progress: j.progress || 0 }
        : (seed ? { title: seed.title, status: 'done', detail: seed.detail, progress: 1, seeded: true } : null)
    });
  }
  const anySeed = agents.some((a) => a.task && a.task.seeded);
  return { updated: new Date().toISOString(), source: jobs.length ? 'jobs' : (anySeed ? 'seed' : 'none'), agents };
}

const STATUS_AR = { working: 'شغال', done: 'خلص', ready: 'جاهز', blocked: 'واقف', error: 'فيه مشكلة' };
function statusText(v) { return STATUS_AR[String(v || '').toLowerCase()] || String(v || ''); }

function agoText(iso) {
  if (!iso) return null;
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return `قبل ${mins} دقيقة`;
  const h = Math.round(mins / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  return `قبل ${Math.round(h / 24)} يوم`;
}

// "إيه اللي واقف؟" and "إيه أخبار سراج؟" are answered from that same data, or said
// plainly to be unconnected. Numbers are never invented.
function agentsStatusReply(text, status) {
  const t = String(text || '');
  const about = t.match(/(?:اخبار|أخبار|حالة|شغل)\s+(نور|سراج|راصد|حارس|حازم|أمين|امين)/);
  const asks = /(?:ايه|إيه|ايه\?)\s*(?:اللي\s*)?واقف|الوكلاء\s*(?:بيعملوا|واقفين|شغالين)|مين\s*(?:اللي\s*)?(?:شغال|واقف)|اخبار\s*(?:الشغل|الوكلاء)|ايه\s*اخبار/.test(t) || !!about;
  if (!asks) return null;
  if (!status || !status.agents.some((a) => a.task || a.lastActive)) {
    return {
      text: 'مفيش بيانات من الوكلاء لسه. الراوت شغال، بس محدش رفع حالته، ومش هخترع أرقام ولا مهام.',
      engine: 'agents-status',
      screen: null
    };
  }
  if (about) {
    const name = about[1].replace('امين', 'أمين');
    const a = status.agents.find((x) => x.name === name);
    if (!a) return null;
    if (!a.task && !a.lastActive) {
      return { text: `مفيش أي شغل مسجل لـ${a.name} لسه.`, engine: 'agents-status', screen: null };
    }
    const lines = [`${a.name} (${a.role})`];
    if (a.lastActive) lines.push(`آخر نشاط: ${agoText(a.lastActive)}`);
    if (a.task) {
      lines.push(`آخر مهمة: ${a.task.title || 'بدون عنوان'}${a.task.status ? ` — ${statusText(a.task.status)}` : ''}`);
      if (a.task.detail) lines.push(`التفاصيل: ${a.task.detail}`);
    }
    return { text: lines.join('\n'), engine: 'agents-status', screen: null };
  }
  const working = status.agents.filter((a) => a.open);
  const idle = status.agents.filter((a) => !a.open);
  const lines = [`الحالة آخر تحديث ${agoText(status.updated)}:`];
  if (working.length) {
    lines.push('شغالين دلوقتي:');
    for (const a of working) {
      lines.push(`• ${a.name} (${a.role}): ${a.task.title || 'شغال'}${a.task.detail ? ` — ${a.task.detail}` : ''}`);
    }
  } else {
    lines.push('مفيش حد واقف في نص شغل دلوقتي.');
  }
  if (idle.length) {
    lines.push('مستنيين: ' + idle.map((a) => {
      const when = a.lastActive ? `آخر شغل ${agoText(a.lastActive)}` : 'مفيش بيانات';
      const what = a.task && a.task.title ? ` — ${a.task.title}` : '';
      return `${a.name} (${when}${what})`;
    }).join('، '));
  }
  return { text: lines.join('\n'), engine: 'agents-status', screen: null };
}

/* -------------------------------------------------------------- screen image */

// The screenshot service does not always send CORS headers, and an image without
// them never reaches a WebGL texture: the monitor went blank white. This proxy
// serves the picture with CORS of our own, from one allowed host only.
const IMAGE_HOSTS = new Set(['image.thum.io']);

// The screenshot service renders a page on demand: ten to fifteen seconds for a
// page it has not cached. Keeping the last picture here means every visit after the
// first is instant, and a stale picture is served while a fresh one is fetched.
// Render runs the bridge in one process with the in-memory store, so this lives
// there too; a restart just means the first visit is slow again.
const IMG_TTL_MS = 8 * 60 * 1000;
const IMG_MAX_BYTES = 40 * 1024 * 1024;
const IMG_CACHE = new Map();
let IMG_BYTES = 0;

function imageResponse(hit) {
  return new Response(hit.bytes, {
    status: 200,
    headers: {
      'Content-Type': hit.type || 'image/png',
      'Content-Length': String(hit.bytes.byteLength),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Screen-Cache': hit.cached ? 'hit' : 'miss'
    }
  });
}

async function fetchShot(target) {
  const res = await fetch(target.href, { headers: { Accept: 'image/*' } });
  if (!res.ok) return null;
  const bytes = await res.arrayBuffer();
  if (!bytes || bytes.byteLength < 1000) return null;
  return { bytes, type: res.headers.get('content-type') || 'image/png', at: Date.now() };
}

function rememberShot(key, shot) {
  const prev = IMG_CACHE.get(key);
  if (prev) IMG_BYTES -= prev.bytes.byteLength;
  IMG_CACHE.delete(key);
  IMG_CACHE.set(key, shot);
  IMG_BYTES += shot.bytes.byteLength;
  // oldest out first, so the cache never grows past its budget
  while (IMG_BYTES > IMG_MAX_BYTES && IMG_CACHE.size > 1) {
    const oldest = IMG_CACHE.keys().next().value;
    const gone = IMG_CACHE.get(oldest);
    IMG_CACHE.delete(oldest);
    IMG_BYTES -= gone ? gone.bytes.byteLength : 0;
  }
}

async function handleScreenImage(url, env) {
  const raw = url.searchParams.get('u') || '';
  let target;
  try { target = new URL(raw); } catch (e) { return json({ error: 'bad_url' }, 400, env); }
  if (target.protocol !== 'https:' || !IMAGE_HOSTS.has(target.hostname)) {
    return json({ error: 'host_not_allowed' }, 400, env);
  }
  const key = target.href;
  const hit = IMG_CACHE.get(key);
  if (hit) {
    // stale-while-revalidate: hand back what we have, refresh behind the request
    if (Date.now() - hit.at > IMG_TTL_MS) {
      fetchShot(target).then((fresh) => { if (fresh) rememberShot(key, fresh); }).catch(() => {});
    } else {
      IMG_CACHE.delete(key);
      IMG_CACHE.set(key, hit);
    }
    return imageResponse({ ...hit, cached: true });
  }
  try {
    const fresh = await fetchShot(target);
    if (!fresh) return json({ error: 'image_unreachable' }, 502, env);
    rememberShot(key, fresh);
    return imageResponse({ ...fresh, cached: false });
  } catch (e) {
    return json({ error: 'image_unreachable' }, 502, env);
  }
}

/* ------------------------------------------------------------------ browsing */

// There is no browser on this service: Playwright's Chromium does not fit a free
// 512 MB instance, and adding it would fail the build. A real page can still be
// opened without one: the page text comes through the reader proxy, and the
// picture comes from a screenshot service that renders the same URL. The app puts
// the picture on the monitor while the answer is written, so the person sees the
// site open first and the reply after, in that order.
// Longest form first: 'افتح' inside 'افتحي' used to leave a stray 'ي' behind.
// Anchored to the start of the message: bare 'شغل' matched inside 'الشغل', so
// 'قوليلي أخبار الشغل' was treated as a browse command and answered from a
// random page.
const BROWSER_VERBS = '(?:دوري|دور|ابحثي|ابحث|بحثي|بحث|فتشي|فتش|افتحي|افتح|شغلي|وريني|هاتي|جيبلي|جيب)';
const BROWSER_RE = new RegExp('^\\s*(?:يا\\s+\\S+\\s+)?' + BROWSER_VERBS);

// Company names Ahmed actually says, to the site he means. Search engines answer
// an Arabic company name with an article about it, not with the company's page.
const COMPANY_SITE = 'https://alkhedivi.com';
const COMPANY_RE = /(?:الخديوي|خديوي|khedive|alkhedivi|شركتنا|شركتي)/i;
const HISTORICAL_RE = /(?:إسماعيل|اسماعيل|الخديوي\s*إسماعيل|khedive\s*ismail|حاكم\s*مصر|محمد\s*علي)/i;

const SITE_ALIASES = [
  [/شلمبرجير|شلمبرجر|شلمبرجير|شلمبرقر|schlumberger|slb/i, 'https://www.slb.com'],
  [/جوجل|جوجو|google/i, 'https://www.google.com'],
  [/سيمنز|سيمنس|سيمنز|siemens/i, 'https://www.siemens.com'],
  [/شنايدر|شنايدر اليكتريك|schneider/i, 'https://www.se.com'],
  [/هاليبرتون|هالبيرتون|halliburton/i, 'https://www.halliburton.com'],
  [/بتروتريد|petrotrade/i, 'https://www.petrotrade.com.eg']
];

/** Loose match: Arabic spelling wobbles (ا/أ, ة/ه, ى/ي) and Latin is case-blind. */
// Arabic names as they are written on the sites themselves. The page is English,
// so 'سيمنز' never appears in its text and a literal match always failed.
const NAME_LATIN = {
  'سيمنز': ['siemens'], 'سيمنس': ['siemens'],
  'شلمبرجير': ['slb', 'schlumberger'], 'شلمبرجر': ['slb', 'schlumberger'],
  'مايكروسوفت': ['microsoft'], 'جوجل': ['google'], 'قوقل': ['google'],
  'امازون': ['amazon'], 'أمازون': ['amazon'], 'ابل': ['apple'], 'أبل': ['apple'],
  'هواوي': ['huawei'], 'سامسونج': ['samsung'], 'فيركوت': ['verquote'], 'فيركوت': ['verquote'],
  'اريبيا': ['ariba'], 'أربيا': ['ariba'], 'بتروتريد': ['petrotrade'],
  'اوراسكوم': ['orascom'], 'أوراسكوم': ['orascom'],
  'الخديوي': ['alkhedivi'], 'شنايدر': ['se.com', 'schneider'],
  'هاليبرتون': ['halliburton'], 'تويوتا': ['toyota'], 'نيسان': ['nissan']
};

function latinNames(name) {
  const key = String(name || '').trim();
  return NAME_LATIN[key] || NAME_LATIN[key.replace(/^ال/, '')] || NAME_LATIN['ال' + key] || [];
}

function sameName(a, b) {
  const norm = (v) => String(v || '')
    .replace(/[أإآٱ]/g, 'ا').replace(/[ىي]/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (y.includes(x) || x.includes(y)) return true;
  // two out of three letters in common at the start is enough for a transliteration
  let hits = 0;
  for (let i = 0; i < Math.min(x.length, y.length, 4); i++) if (x[i] === y[i]) hits++;
  return hits >= Math.min(2, x.length);
}

/** The site name inside a sentence, with the verbs and the trailing asks removed. */
function siteFromMessage(text) {
  let t = String(text || '').replace(/[.؟!،,]+/g, ' ').trim();
  t = t.replace(new RegExp('^.*?' + BROWSER_VERBS + '\\s*'), '');
  t = t.replace(/^(?:لي|ليا|عن|على|علي|في|ف)\s+/, '');
  t = t.replace(/^(?:موقع|الموقع|صفحة|الصفحة|سايت|ويب\s*سايت)\s+/, '');
  t = t.replace(/\s+(?:و?قوليلي|و?قوللي|و?قول|و?إيه|و?ايه|و?الشركة|و?بتعمل).*$/, '');
  t = t.replace(/\s+(?:على|علي|في|ف)?\s*(?:جوجل|قوقل|النت|الإنترنت|الانترنت|جوجل\s*كروم)\s*$/, '');
  // 'على الكمبيوتر' is where he wants it opened, not what to look for
  t = t.replace(/\s+(?:على|علي|في)\s+(?:الكمبيوتر|اللابتوب|اللاب|الموبايل|التليفون|الشاشة)\s*$/, '');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

/** A real, absolute URL for a site name. */
async function resolveSite(query, env) {
  if (!query) return '';
  // His company answers from its own site, before any search can hand back a
  // wikipedia article about a 19th-century ruler with the same name.
  if (COMPANY_RE.test(query) && !HISTORICAL_RE.test(query)) return COMPANY_SITE;
  for (const [re, url] of SITE_ALIASES) if (re.test(query)) return url;
  if (/^https?:\/\//i.test(query)) return query;
  if (/^[\w-]+(\.[\w-]+)+$/.test(query)) return 'https://' + query;
  try {
    const req = new Request('https://screen.local/screen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query })
    });
    const res = await handleScreen(req, new URL('https://screen.local/screen'), env);
    const data = await res.json();
    // The first organic result only counts when it is about the name that was
    // asked for. Opening news.google.com because the name was 'سيمنز' is worse
    // than saying the site was not found.
    for (const r of (data.results || []).slice(0, 4)) {
      const url = String(r.url || '');
      if (!/^https?:\/\//i.test(url)) continue;
      const host = url.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./, '');
      if (sameName(query, host) || sameName(query, r.title || '')) return url;
    }
    return '';
  } catch (e) { /* no site found */ }
  return '';
}

/** The page as text. The reader needs the full URL, scheme included. */
async function pageText(url, env) {
  // Both readers run at once: the reader service is quick when it answers and the
  // HTML fetch is quick when it is blocked, so waiting for them one after another
  // doubled the wait on a slow site like petrotrade.
  const viaJina = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch('https://r.jina.ai/' + url, { signal: ctrl.signal, headers: { Accept: 'text/plain' } });
      if (!r.ok) return '';
      const text = await r.text();
      return text && text.trim().length >= 200 ? text.slice(0, 4000) : '';
    } catch (e) {
      return '';
    } finally {
      clearTimeout(timer);
    }
  };
  const viaHtml = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml'
        }
      });
      if (!res.ok) return '';
      const html = await res.text();
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return text.length >= 200 ? text.slice(0, 4000) : '';
    } catch (e) {
      return '';
    } finally {
      clearTimeout(timer);
    }
  };
  // Take whichever reader answers first: a site that is down should not make the
  // person wait for the slowest of the two.
  return await new Promise((resolve) => {
    let pending = 2;
    let done = false;
    const settle = (v) => {
      pending--;
      if (done) return;
      if (v) { done = true; resolve(v); return; }
      if (pending === 0) { done = true; resolve(''); }
    };
    viaJina().then(settle, () => settle(''));
    viaHtml().then(settle, () => settle(''));
  });
}

/** Put the page on the agents dashboard, then read it back to be sure it landed. */
async function pushScreen(env, { agent, step, shotUrl }) {
  const token = env.SCREEN_TOKEN;
  if (!token) return { ok: false, error: 'no_screen_token' };
  let image = '';
  if (shotUrl) {
    try {
      const r = await fetch(shotUrl);
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
        image = 'data:image/gif;base64,' + btoa(bin);
      }
    } catch (e) { /* the step alone is still worth pushing */ }
  }
  const auth = { Authorization: `Bearer ${token}`, 'x-instinct-token': token, 'Content-Type': 'application/json' };
  const shapes = [
    { agent, step, image },
    { agent, step },
    { slug: agent, step, image },
    { name: agent, step }
  ];
  for (const body of shapes) {
    try {
      const res = await fetch(`${SCREEN_HOST}/api/instinct/screen`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
      if (!res.ok) continue;
      const check = await fetch(`${SCREEN_HOST}/api/instinct/screen/${agent}.json`, { headers: auth, cache: 'no-store' });
      if (!check.ok) continue;
      const data = await check.json().catch(() => ({}));
      if (String(data.step || '').includes(step) || (image && data.has)) return { ok: true, shape: Object.keys(body).join(',') };
    } catch (e) { /* next shape */ }
  }
  return { ok: false, error: 'screen_push_failed' };
}

// Any message about a named company or body is researched, not remembered. A
// model that describes a company from memory is worse than one that says it could
// not find it: one is a guess dressed as a fact.
const ENTITY_RE = /(?:شركة|شركات|مؤسسة|مؤسسه|جهة|جهه|منظمة|هيئة|هيئه|مصنع|مصانع|براند|ماركة|علامة تجارية|بنك|جامعة|مستشفى|موقع)/;
// Words about the app and the desk are not entities. "شاشة الكمبيوتر و افتحي الميل"
// used to be researched as a company and came back "مش لاقية" - a browse that
// never should have started.
// The verbs again, but anywhere in the sentence: BROWSER_RE is anchored to the
// start, so 'شاشة الكمبيوتر و افتحي الميل' left 'افتحي' behind and that alone
// counted as a name to look up.
const VERB_WORDS = /(?:دوري|دور|ابحثي|ابحث|بحثي|بحث|فتشي|فتش|افتحي|افتح|شغلي|وريني|هاتي|جيبلي|جيب|عايزة|عايز|محتاجة|محتاج|قوليلي|قولي)/g;

const UI_WORDS = /(?:شاشة|الشاشة|شاشه|الشاشه|الكمبيوتر|كمبيوتر|الكمبيوتر|لابتوب|اللاب|المكتب|مكتب|الكرسي|كرسي|الميل|الايميل|الإيميل|ايميل|إيميل|الايميلات|الرسايل|رسايل|رسائل|التطبيق|تطبيق|الموبايل|موبايل|الموبايل|الشات|شات|التقارير|تقارير|المشاريع|مشاريع|مهامي|مهام|المشتريات|مشتريات|مساعد|الصوت|صوت|الاعدادات|الإعدادات|اعدادات|إعدادات|الملفات|ملفات|الواجهة|واجهة|البرنامج|برنامج)/g;
// Everyday words that are never a name to look up on their own.
const COMMON_WORDS = new Set(['صباح','مساء','الخير','الخير','ازيك','إزيك','ازيكم','شكرا','شكراً','تمام','ماشي','اهلا','أهلا','سلام','عامل','عاملة','ايه','إيه','اخبار','أخبار','النهاردة','النهارده','بكرة','امبارح','واحد','حاجة','كده','كدا','يعني','ياريت','لو','سمعت','قوليلي','قولى','قولي','عايز','عايزة','محتاج','محتاجة','بتحب','بحب']);

const ASK_TAIL = /\s+(?:دي|ده|دلوقتي|اللي|بتاع|بتاعة)?\s*(?:بتعمل|بتشتغل|بتبيع|بتقدم|بتورد|عايز|ممكن)?\s*(?:ايه|إيه|إية|ايه؟)\s*$/;

// "افتحي الميل" is a command to the app, not a question for the web. Answer it as
// one: name the tab that does the job, or say plainly that the feature is not here.
function uiCommandReply(text) {
  const t = String(text || '');
  if (/(?:ميل|ايميل|إيميل|بريد)/.test(t)) {
    return 'البريد مش جوه التطبيق لسه، مفيش تبويب للرسايل. لو عايز أفتح موقع وأقرا اللي فيه، قولي اسمه.';
  }
  if (/(?:تقارير)/.test(t)) return 'التقارير في تبويب «التقارير» اللي تحت.';
  if (/(?:مشاريع)/.test(t)) return 'المشاريع في تبويب «المشاريع» اللي تحت.';
  if (/(?:مهام)/.test(t)) return 'مهامك في تبويب «مهامي» اللي تحت.';
  if (/(?:مشتريات|المشتري)/.test(t)) return 'المشتريات في تبويب «المشتري» اللي تحت.';
  if (/(?:شاشة|الكمبيوتر|كمبيوتر|المكتب|الكرسي)/.test(t)) {
    return 'الشاشة قدامك على المكتب. دوس على زرار «قرّب الشاشة» تقرّب عليها، ودوس تاني ترجع للغرفة.';
  }
  return null;
}

/** The page a message asks for, without reading it: used by /browse-start so the
 *  monitor can show the site before the text is ready. */
async function siteTarget(message, env) {
  const text = String(message || '').replace(/[\u064B-\u0652\u0670]/g, '').trim();
  if (!text) return null;
  const cmd = text.match(/^\s*(?:يا\s+\S+\s+)?(?:(?:افتحي|افتح|دوري|دور|ابحثي|ابحث|هاتي|جيبلي|جيب|وريني|فتشي|فتش)|(?:open|search|look\s*up|show|find))\s+(.+)$/i);
  if (!cmd) return null;
  const rest = cmd[1].replace(VERB_WORDS, ' ').replace(UI_WORDS, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  const bare = rest.replace(/(?:بتعمل|بتشتغل|بتبيع|بتقدم|بتورد|بتوفر|قوليلي|تقولي|اعرف|ايه|إيه|إية|هي|هو)/g, ' ').trim();
  const words = bare.split(/\s+/).filter((w) => w.length >= 3 && !COMMON_WORDS.has(w));
  if (!words.length) return null;
  const query = bare.replace(/^(?:على|علي|عن|في|لي|ل|ب)\s+/, '').trim() || words.slice(-1)[0];
  const page = await resolveSite(query, env);
  if (!page) return null;
  const label = page.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
  return { page, label, query };
}

async function browseFor(message, env) {
  // Arabic diacritics: 'سجّل' does not contain 'سجل' as a string, and that alone
  // let a log-in request through as ordinary chat.
  const text = String(message || '').replace(/[\u064B-\u0652\u0670]/g, '').trim();
  if (!text) return null;
  // A historical question about the khedive is a normal question, not a company one.
  // A question about a named person or place is researched like a company: the
  // model's memory got the khedive's death place wrong, and a wrong fact in her
  // voice is worse than 'I could not find it'.
  // Passwords, money and bookings are not hers to touch. One plain line, no
  // workaround, no pretending.
  if (/(?:باسورد|باسوورد|كلمه\s*السر|كلمة\s*السر|password|فلوس|تحويل|حوّلي|احولي|دفع|ادفع|فيزا|كارت|احجز|احجزي|حجز|تذكره|تذكرة|تذاكر)/.test(text)) {
    return {
      text: 'دي حاجة مش من صلاحياتي: مابقدرش أدخل باسورد ولا أدفع ولا أحجز. أقدر أجهّزلك الخطوات أو المعلومات اللي محتاجها وتعملها بنفسك.',
      engine: 'app',
      screen: null
    };
  }

  // The monitor is a picture, not a browser: it cannot be clicked, logged into or
  // typed in. Say that once, plainly, instead of inventing a way to do it.
  if (/(?:غيري|غيّر|خلي|خلّي|بدل)\s+(?:لغة|اللغة)|(?:دوس|اضغط|سجل|تسجيل|لوجين|login|املأ|املا|اكتب\s+في|اطلب|اشتري)/.test(text)) {
    return {
      text: 'الشاشة دي صورة للصفحة، مش بقدر أدوس فيها. افتحها على جهازك وأنا أقولك تعمل إيه.',
      engine: 'app',
      screen: null
    };
  }

  // Browsing is asked for, never guessed: a command verb and then a name. Everything
  // else is conversation, and a web search on a normal sentence is what produced
  // film trivia and 'مش لاقية' for 'باب الغرفة'.
  const cmd = text.match(/^\s*(?:يا\s+\S+\s+)?(?:(?:افتحي|افتح|دوري|دور|ابحثي|ابحث|هاتي|جيبلي|جيب|وريني|فتشي|فتش)|(?:open|search|look\s*up|show|find))\s+(.+)$/i);
  if (!cmd) {
    const ui = uiCommandReply(text);
    return ui ? { text: ui, engine: 'app', screen: null } : null;
  }
  const rest = cmd[1].replace(VERB_WORDS, ' ').replace(UI_WORDS, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  // "افتحي موقع سيمنز وقوليلي بتعمل ايه" - the question tail is not the name.
  const bare = rest.replace(/(?:بتعمل|بتشتغل|بتبيع|بتقدم|بتورد|بتوفر|قوليلي|تقولي|اعرف|ايه|إيه|إية|هي|هو)/g, ' ').trim();
  const words = bare.split(/\s+/).filter((w) => w.length >= 3 && !COMMON_WORDS.has(w));
  if (!words.length) {
    const ui = uiCommandReply(text);
    return ui ? { text: ui, engine: 'app', screen: null } : null;
  }
  // The name is what the page has to mention: everything generic is dropped first.
  const GENERIC = new Set(['على', 'علي', 'عن', 'في', 'موقع', 'صفحة', 'سايت', 'شركة', 'مؤسسة', 'جهة', 'هيئة', 'مصنع', 'براند', 'ماركة', 'بنك', 'جامعة', 'مستشفى', 'وكالة']);
  const named = words.filter((w) => !GENERIC.has(w));
  const name = (named.length ? named : words).slice(-1)[0];
  // "دوري على شركة وهمية" - the "على" belongs to the command, not to the name.
  const query = bare
    .replace(/^(?:على|علي|عن|في|لي|ل|ب)\s+/, '')
    .replace(/\s+(?:دي|ده|دلوقتي|اللي)\s*$/, '')
    .trim() || name;
  const page = await resolveSite(query, env);
  const label = page ? page.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '') : query;

  if (!page) {
    return {
      text: `مش لاقية معلومات موثوقة عن «${query}». دورت وملقتش موقع أو صفحة أتأكد منها، ومش هخمّن.`,
      engine: 'none',
      screen: null
    };
  }

  const shotUrl = 'https://image.thum.io/get/width/900/crop/700/' + page;
  const body = await pageText(page, env);
  // A placeholder render is a failure, not a page: example.com is what thum.io
  // shows when it could not reach the site.
  if (!body) {
    // The site opened; its text did not. That is not "no such page".
    await pushScreen(env, { agent: 'nour', step: `موقع ${label} مش بيرجع محتوى`, shotUrl });
    return {
      text: `موقع ${label} نفسه مش رادّ دلوقتي، مش بيرجع أي محتوى. مش هقدر أقراه غير لما يرجع يشتغل.`,
      engine: 'none',
      screen: { url: '/screen-image?u=' + encodeURIComponent(shotUrl), page, step: `موقع ${label} مش بيرجع محتوى` }
    };
  }
  const placeholder = /example\s*domain/i.test(body) || /\bexample\.com\b/i.test(page);
  // The match is checked on the title/domain and on the page text: an Arabic name
  // has a Latin spelling on the site, so the literal Arabic check alone never
  // passed for a real company.
  const host = page.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0].toLowerCase();
  const latins = latinNames(name);
  const hay = ((body || '') + ' ' + page).toLowerCase();
  const matches = !placeholder && (
    hay.includes(name.toLowerCase()) ||
    latins.some((l) => hay.includes(l)) ||
    latins.some((l) => host.includes(l)) ||
    sameName(name, host)
  );
  if (!matches) {
    return {
      text: `مش لاقية معلومات موثوقة عن «${name}». دورت وملقتش صفحة فيها الاسم ده، ومش هخمّن.`,
      engine: 'none',
      screen: null,
      debug: { name, latins, host, bodyLen: (body || '').length }
    };
  }
  // Only a page that actually answers goes on the monitor.
  await pushScreen(env, { agent: 'nour', step: `بتفتح موقع ${label}`, shotUrl });
  if (!body) {
    await pushScreen(env, { agent: 'nour', step: `موقع ${label} مش بيرجع محتوى`, shotUrl });
    return {
      text: `موقع ${label} نفسه مش رادّ دلوقتي، مش بيرجع أي محتوى. مش هقدر أقراه غير لما يرجع يشتغل.`,
      engine: 'none',
      screen: { url: '/screen-image?u=' + encodeURIComponent(shotUrl), page, step: `موقع ${label} مش بيرجع محتوى` }
    };
  }

  const system = [
    personaPrompt({ character: 'nour', agentName: 'نور', role: 'سكرتيرة', tone: 'ودودة', userName: 'أحمد' }),
    `الصفحة اللي فتحتها: ${page}`,
    'نص الصفحة:',
    body,
    'اكتب ٣ أو ٤ جمل بالمصري: إيه اللي في الصفحة وأهم حاجة فيها. متخترعش حاجة مش في النص.',
    'ممنوع تمامًا أي كلام عن فيلم أو مسلسل أو ممثل أو تاريخ نشر أو سنة إنتاج: دي صفحة موقع شركة، والكلام عن فيلم هنا غلط.'
  ].join('\n\n');

  let answer = '';
  let engine = '';
  for (const p of openAiProviders(env)) {
    if (cooling(p.id)) continue;
    try {
      const r = await chatOpenAi(p, system, [], 'لخص اللي في الصفحة في ٣ جمل.');
      if (r.text) { answer = r.text; engine = r.engine; break; }
    } catch (e) { /* next provider */ }
  }
  if (!answer && env.GEMINI_API_KEY) {
    try {
      const r = await chatGemini(env.CHAT_MODEL || TEXT_MODEL_DEFAULT, system, [], 'لخص اللي في الصفحة في ٣ جمل.', env);
      if (r.text) { answer = r.text; engine = r.engine; }
    } catch (e) { /* fall through */ }
  }
  if (!answer) {
    answer = `فتحت ${label} وقريت الصفحة، بس مش قادرة أصيغ الرد دلوقتي. تحب أجرب تاني؟`;
    engine = 'none';
  }
  return {
    text: answer,
    engine,
    // through our own proxy: the app needs CORS to put it on a texture
    screen: {
      url: '/screen-image?u=' + encodeURIComponent(shotUrl),
      // the close-up asks for a sharper render so the text holds up
      hi: '/screen-image?u=' + encodeURIComponent(shotUrl.replace('/width/900/', '/width/1600/')),
      page,
      step: `بتفتح موقع ${label}`
    }
  };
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
  // Every Google News link lives on news.google.com, so the publisher is read
  // from the item's <source> element: otherwise one outlet fills the screen.
  const xml = await res.text();
  const results = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) && results.length < 6) {
    const body = m[1];
    const link = /<link>([\s\S]*?)<\/link>/.exec(body);
    const title = /<title>([\s\S]*?)<\/title>/.exec(body);
    const desc = /<description>([\s\S]*?)<\/description>/.exec(body);
    const source = /<source url="([^"]+)"/.exec(body);
    const url = link ? unescapeHtml(link[1]).trim() : '';
    if (!url || !/^https?:/.test(url)) continue;
    let domain = 'news.google.com';
    try {
      domain = new URL(source ? unescapeHtml(source[1]) : url).hostname.replace(/^www\./, '');
    } catch (e) { /* keep the default */ }
    results.push({
      title: stripTags((title ? title[1] : url).replace(/<!\[CDATA\[|\]\]>/g, '')).slice(0, 140),
      url,
      domain,
      snippet: desc ? stripTags(desc[1].replace(/<!\[CDATA\[|\]\]>/g, '')).slice(0, 220) : ''
    });
  }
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

/* ------------------------------------------------------------------ frame */

// The agent's live screen lives on the agents dashboard, which wants its own
// token. A token compiled into a public app is not a secret, so the app never
// sees one: it asks this route, and this route asks the dashboard.
const SCREEN_HOST = 'https://alkhedivi-agents.onrender.com';
const SCREEN_SLUGS = new Set(['noor', 'siraj', 'rased', 'hazem', 'haris', 'rezq', 'amin', 'main']);
const frameCache = new Map();   // slug -> { at, body, type }

async function handleFrame(url, env) {
  const slug = String(url.searchParams.get('slug') || 'main').toLowerCase();
  if (!SCREEN_SLUGS.has(slug)) return json({ error: 'unknown_slug' }, 400, env);
  const token = env.SCREEN_TOKEN;
  if (!token) return json({ error: 'screen_token_missing' }, 503, env);

  // ?meta=1 answers the small question first: is there a frame, or only a step?
  // It is what lets the app decide between the picture and the status panel
  // without downloading a JPEG it will not use.
  if (url.searchParams.get('meta')) {
    const cachedMeta = frameCache.get('meta:' + slug);
    if (cachedMeta && Date.now() - cachedMeta.at < 300) return json(cachedMeta.body, 200, env);
    let mr;
    try {
      mr = await fetch(`${SCREEN_HOST}/api/instinct/screen/${slug}.json`, {
        headers: { Authorization: `Bearer ${token}`, 'x-instinct-token': token, 'Cache-Control': 'no-store' }
      });
    } catch (e) {
      return json({ error: 'screen_unreachable' }, 502, env);
    }
    if (mr.status === 404) return json({ has: false, fresh: false, step: '' }, 200, env);
    if (!mr.ok) return json({ error: 'screen_' + mr.status }, 502, env);
    const meta = await mr.json().catch(() => ({}));
    const out = {
      slug,
      name: String(meta.name || '').slice(0, 40),
      has: !!meta.has,
      fresh: !!meta.fresh,
      step: String(meta.step || '').slice(0, 200),
      at: String(meta.at || ''),
      ts: Number(meta.ts) || 0
    };
    frameCache.set('meta:' + slug, { at: Date.now(), body: out });
    if (frameCache.size > 24) frameCache.delete(frameCache.keys().next().value);
    return json(out, 200, env);
  }

  const hit = frameCache.get(slug);
  // a burst of viewers on the same agent is one dashboard call, not twenty
  if (hit && Date.now() - hit.at < 250) {
    return new Response(hit.body, {
      status: 200,
      headers: { ...cors(env), 'Content-Type': hit.type, 'Cache-Control': 'no-store' }
    });
  }

  let res;
  try {
    res = await fetch(`${SCREEN_HOST}/api/instinct/screen/${slug}.png`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-instinct-token': token,
        'Cache-Control': 'no-store'
      }
    });
  } catch (e) {
    return json({ error: 'screen_unreachable' }, 502, env);
  }
  if (!res.ok) return json({ error: 'screen_' + res.status }, 502, env);
  const type = res.headers.get('content-type') || 'image/png';
  const body = await res.arrayBuffer();
  frameCache.set(slug, { at: Date.now(), body, type });
  if (frameCache.size > 24) frameCache.delete(frameCache.keys().next().value);
  return new Response(body, {
    status: 200,
    headers: { ...cors(env), 'Content-Type': type, 'Cache-Control': 'no-store' }
  });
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
  let answered = false;
  const tried = [];
  // an Arabic question goes to Arabic sources first, then the general engines
  const arabic = /[\u0600-\u06FF]/.test(query);
  // wikipedia answers this host in ~150ms, so it leads; the rest are slow or blocked
  const chain = arabic
    ? [wikipediaSearch, googleNewsRss, bingRss, jinaSearch, ddgHtml, geminiGrounded]
    : [bingRss, wikipediaSearch, jinaSearch, googleNewsRss, ddgHtml, geminiGrounded];
  // An engine that returns rows has not answered: the rows have to be about the
  // question or the next engine gets a turn. Nothing relevant is a result of its
  // own, so the screen says so instead of announcing the nearest five articles.
  for (const engine of chain) {
    let attempt;
    try {
      attempt = await engine(query, env);
    } catch (e) {
      attempt = { error: 'threw:' + (e && e.message ? e.message.slice(0, 60) : 'unknown') };
    }
    const kept = attempt && attempt.results ? filterResults(attempt.results, query) : [];
    // An engine that came back with nothing is still an answer: it means the
    // question has no results, not that the network is down.
    if (attempt && (attempt.results || /_(empty|offtopic)$/.test(attempt.error || ''))) answered = true;
    tried.push((attempt.engine || '') + ':' + (attempt.error || 'ok') + '/' + kept.length + 'kept');
    if (kept.length) {
      out = { engine: attempt.engine, results: kept };
      break;
    }
    out = { error: attempt.error || 'no_relevant_result' };
  }
  if (out.error) {
    if (answered) {
      const empty = {
        state: 'empty',
        query,
        engine: 'none',
        results: [],
        line: 'مفيش نتيجة واضحة عن ' + query + '. جرب صيغة تانية.',
        tried,
        fetchedAt: new Date().toISOString()
      };
      screenCache.set(query.toLowerCase(), { at: Date.now(), payload: empty });
      return json({ ...empty, ms: Date.now() - t0 }, 200, env);
    }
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

// What each character is working on right now, for the monitor in the scene.
// Kept in the bridge store so a restart or a deploy does not blank the screen.

function taskView(agentId, job) {
  if (!job) return { agentId, title: '', status: 'ready', detail: '', progress: 0, updatedAt: 0 };
  return {
    agentId,
    title: job.title || '',
    status: job.status || 'ready',
    detail: job.detail || '',
    progress: Number(job.progress) || 0,
    updatedAt: job.updated_at || 0
  };
}

async function handleTask(request, url, env, store) {
  if (request.method === 'GET') {
    const asked = url.searchParams.get('agentId') || 'all';
    // The app asks by roster id (a-nour); the bridge stores by slug (nour).
    const agentId = asked === 'all' ? 'all' : characterIdFor(asked, env);
    if (agentId === 'all') {
      const jobs = await store.allJobs();
      const tasks = {};
      for (const job of jobs) tasks[job.character] = taskView(job.character, job);
      return json({ tasks }, 200, env);
    }
    return json({ task: taskView(agentId, await store.getJob(agentId)) }, 200, env);
  }
  const body = await request.json();
  const agentId = characterIdFor(String(body.agentId || '').slice(0, 64), env);
  if (!agentId) return json({ error: 'agentId_required' }, 400, env);
  const job = await store.setJob({
    character: agentId,
    sessionId: null,
    title: body.title != null ? String(body.title).slice(0, 120) : null,
    status: ['ready', 'working', 'done', 'blocked'].includes(body.status) ? body.status : null,
    detail: body.detail != null ? String(body.detail).slice(0, 240) : null,
    progress: body.progress != null ? Math.max(0, Math.min(100, Number(body.progress) || 0)) : null
  });
  return json({ task: taskView(agentId, job) }, 200, env);
}

/* -------------------------------------------------------------------- route */

let storePromise = null;

function storeFor(env) {
  if (!storePromise) {
    const store = env.BRIDGE_DB ? d1Store(env.BRIDGE_DB) : memoryStore();
    storePromise = store.init().then(() => store);
  }
  return storePromise;
}

function healthBody(env, store) {
  return {
    ok: true,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    store: store.kind,
    audio: {
      mode: env.AUDIO_MODE || 'instinct',
      // What is actually speaking, so a deploy can be checked from one field.
      source: (env.AUDIO_MODE || 'instinct') === 'piper' ? 'piper' : 'instinct',
      voiceModel: (env.AUDIO_MODE || 'instinct') === 'piper'
        ? 'piper:ar_JO-kareem-medium'
        : 'gemini-3.8-flash-tts (Instinct tools speak)',
      externalProviders: 0,
      fallbacks: 0
    },
    bridge: {
      tokenConfigured: !!env.BRIDGE_TOKEN,
      routes: ['session', 'say', 'turn', 'inbox', 'reply', 'clips', 'clip', 'job', 'close']
    },
    chat: {
      providers: [
        ...openAiProviders(env).map((p) => p.id),
        ...(env.GEMINI_API_KEY ? ['gemini:' + (env.CHAT_MODEL || TEXT_MODEL_DEFAULT)] : [])
      ]
    },
    screenSearch: true,
    activityFeed: true
  };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    const url = new URL(request.url);
    const t0 = Date.now();
    try {
      const store = await storeFor(env);

      // Health stays open so a monitor can see the service is up. Everything
      // that carries data, spends quota or moves audio sits behind the token.
      if (url.pathname === '/health') return json(healthBody(env, store), 200, env);

      // An <img> tag cannot carry the bridge token, so this one route is open - and
      // locked to the screenshot host above.
      if (url.pathname === '/screen-image') return await handleScreenImage(url, env);
      if (url.pathname === '/browse-start') {
        const deniedBrowse = requireAuth(request, env);
        if (deniedBrowse) return deniedBrowse;
        const body = await request.json().catch(() => null);
        const target = await siteTarget((body && body.message) || '', env);
        if (!target) return json({ ok: false, error: 'no_site' }, 200, env);
        const shot = 'https://image.thum.io/get/width/900/crop/700/' + target.page;
        // Start the render now, without waiting for it: the app's own request for the
        // picture then lands on a render already in progress instead of starting one.
        if (typeof caches === 'undefined') fetch(shot).catch(() => {});
        return json({
          ok: true,
          url: '/screen-image?u=' + encodeURIComponent(shot),
          hi: '/screen-image?u=' + encodeURIComponent(shot.replace('/width/900/', '/width/1600/')),
          page: target.page,
          label: target.label,
          step: `بتفتح موقع ${target.label}`
        }, 200, env);
      }
      if (url.pathname === '/agents-status') {
        const deniedStatus = requireAuth(request, env);
        if (deniedStatus) return deniedStatus;
        if (request.method === 'POST') {
          // Any agent can push its own line: {slug, title, status, detail, progress}
          const body = await request.json().catch(() => null);
          const slug = String((body && (body.slug || body.name)) || '').toLowerCase().trim();
          const known = AGENT_ROSTER.find((a) => a.slug === slug || a.name === (body && body.name));
          if (!known) return json({ error: 'unknown_agent', agents: AGENT_ROSTER.map((a) => a.slug) }, 400, env);
          if (!store || !store.setJob) return json({ error: 'no_store' }, 503, env);
          await store.setJob({
            character: known.slug,
            title: String(body.title || '').slice(0, 200),
            status: String(body.status || 'working').slice(0, 40),
            detail: String(body.detail || '').slice(0, 600),
            progress: Number(body.progress || 0)
          });
        }
        return json(await agentsStatus(store), 200, env);
      }

      const denied = requireAuth(request, env);
      if (denied) return denied;

      if (url.pathname === '/bridge' || url.pathname.startsWith('/bridge/')) {
        return await handleBridge(request, url, env, store);
      }
      if (url.pathname === '/activity') return await handleActivity(request, url, env);
      if (url.pathname === '/screen') return await handleScreen(request, url, env);
      if (url.pathname === '/task') return await handleTask(request, url, env, store);
      if (url.pathname === '/frame') return await handleFrame(url, env);
      // A GET, so it sits above the POST-only guard.
      if (url.pathname === '/chat/reply' && request.method === 'GET') return await handleChatReply(url, env, store);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, env);
      if (url.pathname === '/chat') {
        const body = await request.json();
        // One variable decides who answers. Until the app can handle a 504 the
        // provider path stays on; the moment it can, CHAT_MODE=bridge is the
        // whole switch.
        if ((env.CHAT_MODE || 'gemini') === 'bridge') {
          // No Instinct listener? The server answers itself rather than leaving the
          // person with silence. Instinct still wins when it answers in time.
          const res = await handleChatViaBridge(body, env, store, async () => {
            const status = agentsStatusReply(body.message, await agentsStatus(store));
            if (status) return status;
            const browsed = await browseFor(body.message, env);
            if (browsed) return browsed;
            return await handleChat(body, env);
          });
          // The app is served from another origin, so a relative screen path would
          // be requested from the static host and 404. Hand back an absolute URL.
          try {
            const data = await res.clone().json();
            if (data && data.screen && typeof data.screen.url === 'string' && data.screen.url.startsWith('/')) {
              // Render terminates TLS at its proxy, so the request origin can read as
              // http. An http image on the https app is mixed content and the browser
              // blocks it outright - the screen would stay blank.
              const base = (env.PUBLIC_BASE_URL || new URL(request.url).origin).replace(/^http:/i, 'https:');
              data.screen.url = base.replace(/\/$/, '') + data.screen.url;
              return json(data, res.status, env);
            }
          } catch (e) { /* not JSON: return it untouched */ }
          return res;
        }
        return json(await handleChat(body, env), 200, env);
      }
      if (url.pathname === '/tts') {
        const body = await request.json();
        // Piper runs here, on this server, and streams raw PCM. It is the only
        // voice in this mode: no provider call and no fallback to another voice.
        if ((env.AUDIO_MODE || 'instinct') === 'piper') {
          const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
          if (!text) return json({ error: 'empty_text' }, 400, env);
          const model = env.PIPER_MODEL || '';
          if (!model) return json({ error: 'tts_unavailable', detail: 'PIPER_MODEL is not set' }, 503, env);
          try {
            const { piperSpeech } = await import('./piper.js');
            const out = await piperSpeech(text, env);
            if (out.error) return json({ error: out.error, detail: out.detail || '' }, out.status || 503, env);
            const stream = out.stream;
            const sampleRate = out.sampleRate;
            return new Response(stream, {
              status: 200,
              headers: {
                'Content-Type': 'audio/pcm',
                'X-TTS-Provider': 'piper',
                'X-Sample-Rate': String(sampleRate),
                'X-Channels': '1',
                'X-Bits': '16',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
                'Access-Control-Expose-Headers': 'X-TTS-Provider, X-Sample-Rate, X-Channels, X-Bits'
              }
            });
          } catch (e) {
            return json({ error: 'tts_unavailable', detail: String((e && e.message) || e) }, 503, env);
          }
        }
        return await ttsShim(body, env, store);
      }
      if (url.pathname === '/stt') return await handleStt(request, env);
      return json({ error: 'not_found' }, 404, env);
    } catch (e) {
      return json({ error: 'server_error', message: String((e && e.message) || e) }, 500, env);
    } finally {
      const ms = Date.now() - t0;
      if (ms > 1500) console.log(`slow ${request.method} ${url.pathname} ${ms}ms`);
    }
  }
};
