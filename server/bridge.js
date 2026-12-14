// The Instinct bridge: a mailbox the app and an Instinct agent both reach.
//
// Why a mailbox: Render cannot call into Instinct, so nothing is pushed to the
// agent. The app drops a message here, the agent long-polls for it, and writes
// the reply back to the same place. The mailbox holds text and audio only. It
// never holds a key, a model call, or a TTS provider.
//
// Directions
//   app  -> POST /bridge/session  open a conversation
//   app  -> POST /bridge/say      a message for one character
//   app  -> GET  /bridge/turn     long-poll for that message's reply
//   agent-> GET  /bridge/inbox    long-poll for messages of one character
//   agent-> POST /bridge/reply    the answer
//   agent-> GET  /bridge/clips    speech still to be rendered by Instinct
//   agent-> PUT  /bridge/clip/:id the WAV bytes
//
// One live session per character, and a message is only ever visible to the
// character it was addressed to.

import { json, binary, sleep, uid, hashText, requireAuth } from './http.js';

const WAIT_MAX = 90000;
const POLL_MS = 1200;
const DEFAULT_TTL_MIN = 15;
const MAX_TTL_MIN = 60;
const TEXT_MAX = 2000;
const REPLY_MAX = 4000;
const LISTEN_FRESH_MS = 150000;

const CHARACTER = /^[a-z0-9_-]{1,32}$/i;

const DEFAULT_CHARACTERS = {
  // the roster the app seeds today
  'a-nour': 'nour',
  'a-siraj': 'siraj',
  // the roster an older device may still be holding
  'a-layla': 'nour',
  'a-karim': 'siraj',
  'a-hala': 'amin',
  // the slugs themselves
  'a-amin': 'amin',
  'a-hazem': 'hazem',
  'a-raseed': 'raseed',
  'a-hares': 'hares',
  nour: 'nour',
  siraj: 'siraj',
  hares: 'hares',
  hazem: 'hazem',
  raseed: 'raseed',
  amin: 'amin'
};

function characterMap(env) {
  if (!env.CHARACTER_MAP) return DEFAULT_CHARACTERS;
  try {
    return { ...DEFAULT_CHARACTERS, ...JSON.parse(env.CHARACTER_MAP) };
  } catch (e) {
    return DEFAULT_CHARACTERS; // a broken map must not take a route down
  }
}

/** A roster id from the app, or a slug, or anything: one name the bridge knows. */
export function characterIdFor(id, env) {
  const key = String(id || '').trim();
  if (!key) return '';
  const map = characterMap(env);
  const mapped = map[key] || map[key.toLowerCase()];
  return CHARACTER.test(mapped || '') ? mapped : key;
}

/** The app knows a roster id; the bridge knows a character slug. */
export function characterFor(body, env) {
  const asked = String(body.character || '').trim();
  if (CHARACTER.test(asked)) return asked;
  const fromId = characterIdFor(body.agentId, env);
  if (CHARACTER.test(fromId)) return fromId;
  const slug = String(body.agentName || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '');
  return CHARACTER.test(slug) ? slug : 'default';
}

function badRequest(error, env, extra) {
  return json({ error, ...(extra || {}) }, 400, env);
}

function ttlMs(minutes) {
  const n = Number(minutes);
  const bounded = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_TTL_MIN) : DEFAULT_TTL_MIN;
  return bounded * 60000;
}

/** Poll `fn` until it returns something truthy or the wait runs out. */
export async function waitFor(fn, waitMs, pollMs = POLL_MS) {
  const budget = Math.min(Math.max(Number(waitMs) || 0, 0), WAIT_MAX);
  const deadline = Date.now() + budget;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 50)));
  }
}

function toBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (value.buffer instanceof ArrayBuffer) return new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength);
  return null;
}

/** Strip what a voice should not read out: markdown, urls, emoji, bullets. */
export function speechText(raw) {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|]/g, ' ')
    .replace(/^\s*[-•·]\s*/gm, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------- routes */

export async function handleBridge(request, url, env, store) {
  const denied = requireAuth(request, env);
  if (denied) return denied;

  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  /* ---- app: open a conversation -------------------------------------- */
  if (path === '/bridge/session' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const character = String(body.character || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const ttl = ttlMs(body.ttlMinutes);
    const previous = await store.liveSessionOf(character);
    if (previous) await store.closeSession(previous.id);
    const session = await store.createSession({ id: uid('sess'), character, ttlMs: ttl });
    return json({ sessionId: session.id, character, expiresAt: session.expires_at, ttlMinutes: Math.round(ttl / 60000) }, 200, env);
  }

  /* ---- app: say something ------------------------------------------- */
  if (path === '/bridge/say' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const character = String(body.character || '').trim();
    const text = String(body.text || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    if (!text) return badRequest('text_required', env);
    const ttl = ttlMs(body.ttlMinutes);
    let session = body.sessionId ? await store.getSession(String(body.sessionId)) : null;
    if (!session || session.character !== character || session.closed_at || session.expires_at <= Date.now()) {
      session = await store.createSession({ id: uid('sess'), character, ttlMs: ttl });
    } else {
      await store.touchSession(session.id, ttl);
    }
    const id = body.clientId ? String(body.clientId).slice(0, 64) : uid('msg');
    const message = await store.addMessage({
      id,
      sessionId: session.id,
      character,
      text: text.slice(0, TEXT_MAX),
      kind: body.kind === 'task' ? 'task' : 'chat'
    });
    return json({ sessionId: session.id, messageId: message.id, expiresAt: session.expires_at, queued: true }, 200, env);
  }

  /* ---- app: wait for the reply -------------------------------------- */
  if (path === '/bridge/turn' && method === 'GET') {
    const messageId = url.searchParams.get('messageId') || '';
    if (!messageId) return badRequest('messageId_required', env);
    const message = await store.getMessage(messageId);
    if (!message) return json({ state: 'gone', reply: null }, 404, env);
    const wait = Number(url.searchParams.get('wait') || 0);
    const reply = message.replied_at ? await store.replyFor(messageId) : await waitFor(() => store.replyFor(messageId), wait);
    if (!reply) return json({ state: 'pending', messageId, character: message.character, reply: null }, 200, env);
    return json({
      state: 'ready',
      messageId,
      character: reply.character,
      reply: { text: reply.text, clipId: reply.clip_id || null, at: reply.created_at }
    }, 200, env);
  }

  /* ---- agent: pull work -------------------------------------------- */
  if (path === '/bridge/inbox' && method === 'GET') {
    const character = String(url.searchParams.get('character') || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const sessionId = url.searchParams.get('session') || '';
    const wait = Number(url.searchParams.get('wait') || 0);
    const claimed = await waitFor(async () => {
      const rows = await store.claimMessages({ character, sessionId: '', limit: 5 });
      return rows.length ? rows : null;
    }, wait);
    if (sessionId) await store.touchSession(sessionId, ttlMs());
    // The poll itself is the proof that somebody is listening for this character.
    await store.touchAgent(character);
    return json({
      character,
      messages: (claimed || []).map((m) => ({ id: m.id, sessionId: m.session_id, text: m.text, kind: m.kind, at: m.created_at })),
      pending: await store.countPending(character)
    }, 200, env);
  }

  /* ---- agent: answer ------------------------------------------------ */
  if (path === '/bridge/reply' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const messageId = String(body.messageId || '').trim();
    const text = String(body.text || '').trim();
    if (!messageId) return badRequest('messageId_required', env);
    if (!text) return badRequest('text_required', env);
    const message = await store.getMessage(messageId);
    if (!message) return json({ error: 'unknown_message' }, 404, env);
    const existing = await store.replyFor(messageId);
    if (existing) return json({ ok: true, replyId: existing.id, duplicate: true }, 200, env);
    const reply = await store.addReply({
      id: uid('rep'),
      messageId,
      sessionId: message.session_id,
      character: message.character,
      text: text.slice(0, REPLY_MAX),
      clipId: body.clipId ? String(body.clipId).slice(0, 64) : null
    });
    return json({ ok: true, replyId: reply.id }, 200, env);
  }

  if (path === '/bridge/close' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) return badRequest('sessionId_required', env);
    const session = await store.closeSession(sessionId);
    return json({ ok: !!session, sessionId }, 200, env);
  }

  /* ---- speech: the agent renders, the app fetches ------------------- */
  if (path === '/bridge/clips' && method === 'GET') {
    const character = String(url.searchParams.get('character') || '').trim();
    if (character && !CHARACTER.test(character)) return badRequest('character_invalid', env);
    const wait = Number(url.searchParams.get('wait') || 0);
    const clips = await waitFor(async () => {
      const rows = await store.pendingClips({ character, limit: 3 });
      return rows.length ? rows : null;
    }, wait);
    if (character) await store.touchAgent(character);
    return json({
      clips: (clips || []).map((c) => ({
        id: c.id,
        character: c.character,
        text: c.text,
        voice: c.voice || '',
        // Without this the voice reads fusha: the name alone carries no accent.
        style: c.style || ''
      }))
    }, 200, env);
  }

  const clipMatch = /^\/bridge\/clip\/([A-Za-z0-9_-]{4,80})$/.exec(path);
  if (clipMatch) {
    const id = clipMatch[1];
    if (method === 'PUT' || method === 'POST') {
      const clip = await store.getClip(id);
      if (!clip) return json({ error: 'unknown_clip' }, 404, env);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length) return badRequest('empty_audio', env);
      const mime = request.headers.get('content-type') || 'audio/wav';
      await store.setClipReady({ id, bytes: bytes.buffer, mime });
      return json({ ok: true, clipId: id, bytes: bytes.length }, 200, env);
    }
    const clip = await store.getClip(id);
    if (!clip) return json({ error: 'unknown_clip' }, 404, env);
    const bytes = toBytes(clip.bytes);
    if (!bytes) return json({ state: 'pending', clipId: id }, 202, env);
    return binary(bytes, clip.mime || 'audio/wav', { 'X-TTS-Provider': 'instinct', 'X-Clip-Id': id }, env);
  }

  /* ---- the monitor: what the character is doing --------------------- */
  if (path === '/bridge/job' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const character = String(body.character || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const job = await store.setJob({
      character,
      sessionId: body.sessionId || null,
      title: body.title != null ? String(body.title).slice(0, 120) : null,
      status: ['ready', 'working', 'done', 'blocked'].includes(body.status) ? body.status : null,
      detail: body.detail != null ? String(body.detail).slice(0, 240) : null,
      progress: body.progress != null ? Math.max(0, Math.min(100, Number(body.progress) || 0)) : null
    });
    return json({ job }, 200, env);
  }

  if (path === '/bridge/job' && method === 'GET') {
    const character = String(url.searchParams.get('character') || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const job = await store.getJob(character);
    return json({ job }, 200, env);
  }

  /* ---- is this character on duty right now? ------------------------- */
  if (path === '/bridge/status' && method === 'GET') {
    const character = String(url.searchParams.get('character') || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const session = await store.liveSessionOf(character);
    const seen = await store.agentSeen(character);
    // "Live" means a person will get an answer: a conversation is open AND an
    // agent has asked for work in the last two and a half minutes. A session
    // alone only says the app is open.
    const listening = seen > 0 && Date.now() - seen < LISTEN_FRESH_MS;
    return json({
      character,
      session: !!session,
      listening,
      live: !!session && listening,
      lastSeenAt: seen || null,
      expiresAt: session ? session.expires_at : null,
      pending: await store.countPending(character)
    }, 200, env);
  }

  return json({ error: 'not_found' }, 404, env);
}

/* --------------------------------------------------------------- audio shim */

const GEMINI_TTS_DEFAULT = 'gemini-2.5-flash-preview-tts';
const GEMINI_VOICES = new Set([
  'Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede', 'Autonoe',
  'Callirrhoe', 'Charon', 'Despina', 'Enceladus', 'Erinome', 'Fenrir', 'Gacrux',
  'Iapetus', 'Kore', 'Laomedeia', 'Leda', 'Orus', 'Puck', 'Pulcherrima',
  'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Sulafat', 'Umbriel',
  'Vindemiatrix', 'Zephyr', 'Zubenelgenubi'
]);

/** Wrap raw 16-bit mono PCM in a WAV header, which is what the app plays. */
export function pcmToWav(pcm, sampleRate = 24000, channels = 1, bits = 16) {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  const blockAlign = channels * (bits / 8);
  const out = new Uint8Array(44 + bytes.length);
  const view = new DataView(out.buffer);
  const ascii = (off, str) => { for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + bytes.length, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);            // PCM chunk size
  view.setUint16(20, 1, true);             // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);
  ascii(36, 'data');
  view.setUint32(40, bytes.length, true);
  out.set(bytes, 44);
  return out;
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Groq's Arabic speech model answers in about a second, which is what the app
// needs. Voices are fixed by the provider: three women, three men.
const GROQ_TTS_MODEL = 'canopylabs/orpheus-arabic-saudi';
const GROQ_VOICES = {
  female: ['noura', 'aisha', 'lulwa'],
  male: ['fahad', 'sultan', 'abdullah']
};
const GROQ_ALL = new Set([...GROQ_VOICES.female, ...GROQ_VOICES.male]);

export async function groqSpeech({ text, voice, gender, env }) {
  if (!env.GROQ_API_KEY) {
    return { error: 'groq_key_missing', status: 501, body: { error: 'groq_key_missing', hint: 'set GROQ_API_KEY on the service' } };
  }
  const wanted = String(voice || '').trim().toLowerCase();
  const pick = GROQ_ALL.has(wanted)
    ? wanted
    : (String(gender || '').toLowerCase() === 'male' ? GROQ_VOICES.male[0] : GROQ_VOICES.female[0]);

  let res;
  try {
    res = await fetch('https://api.groq.com/openai/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.GROQ_API_KEY },
      body: JSON.stringify({ model: env.GROQ_TTS_MODEL || GROQ_TTS_MODEL, input: text, voice: pick, response_format: 'wav' })
    });
  } catch (e) {
    return { error: 'groq_network', status: 502, body: { error: 'groq_network' } };
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    return { error: 'groq_' + res.status, status: res.status === 429 ? 503 : 502, body: { error: 'groq_' + res.status, voice: pick, detail: String(detail).slice(0, 200) } };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length < 1000) return { error: 'groq_empty_audio', status: 502, body: { error: 'groq_empty_audio', voice: pick } };
  return { bytes, voice: pick };
}

/**
 * Ask Gemini for speech and hand back WAV bytes. No fallback of any kind: a key
 * that cannot use the model is a 501 with the model's own words, so nobody sits
 * waiting for audio that is never coming.
 */
export async function geminiSpeech({ text, voice, style, env }) {
  if (!env.GEMINI_API_KEY) {
    return { error: 'gemini_key_missing', status: 501, body: { error: 'gemini_key_missing', hint: 'set GEMINI_API_KEY on the service' } };
  }
  const model = env.GEMINI_TTS_MODEL || GEMINI_TTS_DEFAULT;
  const wanted = String(voice || '').trim();
  const voiceName = GEMINI_VOICES.has(wanted) ? wanted : 'Kore';
  const spoken = style ? `${String(style).slice(0, 160)}: ${text}` : text;

  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: spoken }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } }
        }
      })
    });
  } catch (e) {
    return { error: 'gemini_network', status: 502, body: { error: 'gemini_network' } };
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // 404 means this key cannot use that model. Say it, do not hide it.
    return {
      error: 'gemini_' + res.status,
      status: res.status === 404 ? 501 : 502,
      body: { error: 'gemini_' + res.status, model, detail: String(detail).slice(0, 240) }
    };
  }

  const data = await res.json();
  const cand = (data.candidates && data.candidates[0]) || {};
  const parts = (cand.content && cand.content.parts) || [];
  const part = parts.find((p) => p.inlineData && p.inlineData.data);
  if (!part) {
    // Say exactly what came back instead of a bare "empty": a model that answers
    // with text, a blocked prompt and a missing candidate are three different
    // problems with three different fixes.
    const said = parts.map((p) => (p.text ? String(p.text).slice(0, 120) : '')).filter(Boolean).join(' ').slice(0, 200);
    return {
      error: said ? 'gemini_text_instead_of_audio' : 'gemini_empty_audio',
      status: 502,
      body: {
        error: said ? 'gemini_text_instead_of_audio' : 'gemini_empty_audio',
        model,
        voice: voiceName,
        finishReason: cand.finishReason || null,
        blockReason: (data.promptFeedback && data.promptFeedback.blockReason) || null,
        partKeys: parts.map((p) => Object.keys(p).join('+')).slice(0, 4),
        text: said || null,
        candidateKeys: Object.keys(cand).slice(0, 8)
      }
    };
  }

  const mime = String(part.inlineData.mimeType || '');
  const rateMatch = /rate=(\d+)/.exec(mime);
  const rate = rateMatch ? Number(rateMatch[1]) : 24000;
  const pcm = base64ToBytes(part.inlineData.data);
  const bytes = mime.includes('wav') ? pcm : pcmToWav(pcm, rate, 1, 16);
  return { bytes, model, voice: voiceName };
}

/**
 * POST /tts keeps its old contract (the app posts text and gets a WAV back),
 * but the bytes now come from Instinct's own voice. No provider is called
 * here, and there is no fallback: if the clip is not rendered in time the
 * answer is an explicit error with the clip id to fetch later.
 */
export async function ttsShim(body, env, store) {
  const mode = env.AUDIO_MODE || 'instinct';
  if (mode === 'disabled') {
    return json({ error: 'audio_disabled' }, 503, env);
  }
  const text = speechText(body.text).slice(0, 1200);
  if (!text) return json({ error: 'empty_text' }, 400, env);

  // The same Gemini voice the assistant speaks with, called from here instead of
  // waiting for a round trip: one to three seconds instead of half a minute.
  if (mode === 'groq') {
    const out = await groqSpeech({ text, voice: body.voice, gender: body.gender, env });
    if (out.error) return json(out.body || { error: out.error }, out.status || 502, env);
    return binary(out.bytes, 'audio/wav', { 'X-TTS-Provider': 'groq', 'X-TTS-Voice': out.voice }, env);
  }

  if (mode === 'gemini') {
    const out = await geminiSpeech({ text, voice: body.voice, style: body.style, env });
    if (!out.error) {
      return binary(out.bytes, 'audio/wav', {
        'X-TTS-Provider': 'gemini',
        'X-TTS-Model': out.model,
        'X-TTS-Voice': out.voice
      }, env);
    }
    // A free key runs out (ten lines a day on some models) and a model can be
    // closed to a key, and neither is a reason for the person to hear nothing.
    // The same line goes to Instinct, and the header says which path answered
    // so a run of slow lines can be traced to the key rather than guessed at.
    const slow = await instinctTts({ body, env, store, text });
    try { slow.headers.set('X-TTS-Fallback', 'gemini:' + out.error); } catch (e) { /* headers already sent */ }
    return slow;
  }

  return instinctTts({ body, env, store, text });
}

/** The Instinct path: register the clip, wait a moment, hand back the WAV or say pending. */
async function instinctTts({ body, env, store, text }) {
  const character = String(body.characterId || body.character || 'default').slice(0, 32);
  const voice = String(body.voice || '').slice(0, 60);
  const style = String(body.style || '').slice(0, 200);
  const hash = hashText(character + '|' + voice + '|' + style + '|' + text);

  let clip = await store.clipByHash(hash);
  if (!clip) clip = await store.putClip({ id: uid('clip'), character, text, voice, style, hash });

  const budget = Number(env.TTS_WAIT_MS || 18000);
  const ready = await waitFor(async () => {
    const row = await store.getClip(clip.id);
    return row && row.status === 'ready' ? row : null;
  }, budget, 800);

  if (!ready) {
    return json({ error: 'tts_pending', clipId: clip.id, character, retryAfterMs: 4000 }, 504, env);
  }
  const bytes = toBytes(ready.bytes);
  if (!bytes) return json({ error: 'tts_empty', clipId: clip.id }, 502, env);
  return binary(bytes, ready.mime || 'audio/wav', {
    'X-TTS-Provider': 'instinct',
    'X-TTS-Cache': ready.ready_at && ready.ready_at < Date.now() - 1000 ? 'hit' : 'miss',
    'X-Clip-Id': ready.id
  }, env);
}
