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
 *   AUDIO_MODE          instinct (default) | disabled
 *   GEMINI_API_KEY      chat + speech-to-text
 *   OPENHANDS_API_KEY   optional, chat via OpenHands
 *   ALLOWED_ORIGIN      e.g. https://melsofany.github.io
 *   BRIDGE_DB           Cloudflare D1 binding; absent means in-process store
 */

import { cors, json, requireAuth } from './http.js';
import { handleBridge, ttsShim, characterIdFor } from './bridge.js';
import { handleModelApi } from './model-api.js';
import { settingsPage } from './settings-page.js';
import { handleChatViaBridge, handleChatReply } from './chat-bridge.js';
import { memoryStore, d1Store } from './store.js';
import { dutyTable, agentTokens, roster } from './config.js';
import { scheduleTable } from './schedule.js';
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

/* ------------------------------------------------------- public status page */

/**
 * GET / is the one page anyone can open: no token, and nothing on it that
 * belongs to anyone. It says whether the bridge is up, which characters are
 * on duty, how many messages are waiting, and when the last message and the
 * last answer moved. No message text, no tokens, no work.
 */
function htmlPage(body, env) {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...cors(env) }
  });
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function cairoTime(ms) {
  if (!ms) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: true
    }).format(new Date(ms));
  } catch (e) {
    return new Date(ms).toISOString().slice(11, 16) + ' UTC';
  }
}

const ARABIC_DAYS = {
  sun: 'الأحد', mon: 'الاثنين', tue: 'الثلاثاء', wed: 'الأربعاء',
  thu: 'الخميس', fri: 'الجمعة', sat: 'السبت'
};

function arabicDays(days) {
  const list = (days || []).map((d) => ARABIC_DAYS[String(d).toLowerCase().slice(0, 3)] || d);
  return list.join(' · ');
}

function minimalStatusPage(env) {
  return htmlPage(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>جسر الوكلاء</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e8eaf0;margin:0;padding:28px;line-height:1.6}h1{font-size:1.4rem;margin:0 0 6px}.ok{color:#4ade80}</style>
</head><body><h1>جسر الوكلاء</h1><p class="ok">الخدمة شغالة.</p></body></html>`, env);
}

async function statusPage(env, store) {
  try {
    const now = Date.now();
    const rows = [];
    for (const state of await scheduleTable(env, store)) {
      let pending = 0;
      let seen = 0;
      if (store) {
        try { pending = await store.countPending(state.character); } catch (e) { /* page still renders */ }
        try { seen = await store.agentSeen(state.character); } catch (e) { /* page still renders */ }
      }
      rows.push({
        name: state.name || state.character,
        onDuty: !!state.onDuty,
        window: state.window || null,
        clock: state.clock || null,
        pending: Number(pending) || 0,
        listening: seen > 0 && now - seen < 150000
      });
    }
    let last = {};
    if (store && typeof store.lastActivity === 'function') {
      try { last = (await store.lastActivity()) || {}; } catch (e) { last = {}; }
    }
    const storeKind = store ? store.kind : 'unavailable';
    const cards = rows.map((r) => `
      <li class="agent">
        <div class="who"><span class="name">${escapeHtml(r.name)}</span>
          <span class="badge ${r.onDuty ? 'on' : 'off'}">${r.onDuty ? 'في وقت العمل' : 'خارج وقت العمل'}</span></div>
        <div class="meta">${r.pending > 0 ? r.pending + ' رسالة مستنية' : 'مفيش رسايل مستنية'}${r.listening ? ' · بيسأل دلوقتي' : ''}</div>
        ${r.window ? `<div class="meta small">${escapeHtml(arabicDays(r.window.days))} — ${escapeHtml(r.window.from)} إلى ${escapeHtml(r.window.to)} (القاهرة)</div>` : ''}
      </li>`).join('');
    return htmlPage(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>جسر الوكلاء — الحالة</title>
<style>
  body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e8eaf0;margin:0;padding:24px;line-height:1.65}
  h1{font-size:1.35rem;margin:0 0 4px}
  .sub{color:#9aa3b2;font-size:.85rem;margin:0 0 18px}
  .live{display:inline-block;background:#14351f;color:#4ade80;border:1px solid #2b6b3f;border-radius:999px;padding:2px 12px;font-size:.8rem;margin-bottom:16px}
  ul{list-style:none;padding:0;margin:0 0 20px}
  .agent{background:#161a21;border:1px solid #232936;border-radius:12px;padding:12px 14px;margin-bottom:10px}
  .who{display:flex;align-items:center;justify-content:space-between;gap:10px}
  .name{font-weight:600}
  .badge{font-size:.72rem;border-radius:999px;padding:2px 10px;border:1px solid}
  .badge.on{background:#12321d;color:#4ade80;border-color:#2b6b3f}
  .badge.off{background:#2a1c1c;color:#fca5a5;border-color:#5b2c2c}
  .meta{color:#9aa3b2;font-size:.82rem;margin-top:3px}
  .meta.small{font-size:.75rem;color:#6f7889}
  table{width:100%;border-collapse:collapse;font-size:.85rem}
  td{padding:5px 0;border-bottom:1px solid #1e2431;color:#c8cedb}
  td.k{color:#9aa3b2;width:45%}
  footer{color:#6f7889;font-size:.75rem;margin-top:18px}
</style></head>
<body>
  <h1>جسر الوكلاء</h1>
  <p class="sub">حالة الخدمة والوكلاء — صفحة عامة، من غير أي محتوى رسايل.</p>
  <div class="live">الخدمة شغالة</div>
  <ul>${cards}</ul>
  <table>
    <tr><td class="k">آخر رسالة وصلت</td><td>${escapeHtml(cairoTime(last.lastMessageAt))}</td></tr>
    <tr><td class="k">آخر رد اتبعت</td><td>${escapeHtml(cairoTime(last.lastReplyAt))}</td></tr>
    <tr><td class="k">التخزين</td><td>${escapeHtml(storeKind)}</td></tr>
  </table>
  <footer>التوقيت بتوقيت القاهرة · ${escapeHtml(cairoTime(now))}</footer>
</body></html>`, env);
  } catch (e) {
    return minimalStatusPage(env);
  }
}

/* -------------------------------------------------------------------- route */

let storePromise = null;

// Postgres first (the one that survives a restart), then Cloudflare D1, then
// the in-process store. The bridge never learns which one it got.
function storeFor(env) {
  if (!storePromise) {
    storePromise = (async () => {
      if (env.DATABASE_URL) {
        const { default: pg } = await import('pg');
        const { pgStore } = await import('./pg-store.js');
        const pool = new pg.Pool({
          connectionString: env.DATABASE_URL,
          max: Number(env.PG_POOL || 3),
          // Neon and every hosted Postgres hand out a certificate the Node
          // trust store does not carry; sslmode=require is the contract.
          ssl: /sslmode=require|neon\.tech|supabase|render\.com/.test(env.DATABASE_URL)
            ? { rejectUnauthorized: false }
            : undefined
        });
        const store = pgStore(pool);
        await store.init();
        return store;
      }
      const store = env.BRIDGE_DB ? d1Store(env.BRIDGE_DB) : memoryStore();
      await store.init();
      return store;
    })();
  }
  return storePromise;
}

async function healthBody(env, store) {
  return {
    ok: true,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    store: store.kind,
    audio: {
      mode: env.AUDIO_MODE || 'instinct',
      source: 'instinct',
      voiceModel: 'gemini-3.8-flash-tts (Instinct tools speak)',
      externalProviders: 0,
      fallbacks: 0
    },
    bridge: {
      tokenConfigured: !!env.BRIDGE_TOKEN,
      mailboxes: Object.keys(agentTokens(env)).length,
      timezone: roster(env).timezone,
      routes: ['session', 'say', 'turn', 'inbox', 'reply', 'clips', 'clip', 'job', 'close', 'schedule']
    },
    characters: (await scheduleTable(env, store)).map((d) => ({
      character: d.character, name: d.name, onDuty: d.onDuty, window: d.window, days: d.window.days
    })),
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
      // The public page comes before the store is opened, so a database
      // problem still leaves a page that says the service is up.
      if (url.pathname === '/') {
        let pageStore = null;
        try { pageStore = await storeFor(env); } catch (e) { pageStore = null; }
        return await statusPage(env, pageStore);
      }

      const store = await storeFor(env);

      // Health stays open so a monitor can see the service is up. Everything
      // that carries data, spends quota or moves audio sits behind the token.
      if (url.pathname === '/health') return json(await healthBody(env, store), 200, env);
      if (url.pathname === '/settings') return settingsPage(env);

      // The bridge authorizes per caller — the app's master token, or one
      // agent's own mailbox token — so it is dispatched before the app gate.
      if (url.pathname === '/bridge' || url.pathname.startsWith('/bridge/')) {
        return await handleBridge(request, url, env, store);
      }
      if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
        return await handleModelApi(request, url, env, store);
      }
      const denied = requireAuth(request, env);
      if (denied) return denied;
      if (url.pathname === '/activity') return await handleActivity(request, url, env);
      if (url.pathname === '/screen') return await handleScreen(request, url, env);
      if (url.pathname === '/task') return await handleTask(request, url, env, store);
      // A GET, so it sits above the POST-only guard.
      if (url.pathname === '/chat/reply' && request.method === 'GET') return await handleChatReply(url, env, store);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, env);
      if (url.pathname === '/chat') {
        const body = await request.json();
        // One variable decides who answers. Until the app can handle a 504 the
        // provider path stays on; the moment it can, CHAT_MODE=bridge is the
        // whole switch.
        if ((env.CHAT_MODE || 'gemini') === 'bridge') return await handleChatViaBridge(body, env, store);
        return json(await handleChat(body, env), 200, env);
      }
      if (url.pathname === '/tts') return await ttsShim(await request.json(), env, store);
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
