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

import { json, binary, sleep, uid, hashText, authorize } from './http.js';
import { characterMap, dutyFor, dutyTable, roster } from './config.js';
import { scheduleTable, saveSchedule, paperclipLastError } from './schedule.js';

const WAIT_MAX = 90000;
const POLL_MS = 1200;
const DEFAULT_TTL_MIN = 15;
const MAX_TTL_MIN = 60;
const TEXT_MAX = 2000;
const REPLY_MAX = 4000;
const LISTEN_FRESH_MS = 150000;

const CHARACTER = /^[a-z0-9_-]{1,64}$/i;

// An id an older device still holds for a character who has no mailbox yet.
// He gets one by adding a single entry to characters.js.
const LEGACY_IDS = { 'a-hala': 'amin' };

// The roster, the mailboxes and the duty hours all come from characters.js.
// CHARACTER_MAP in the environment still wins, for a one-off remap.
function mapFor(env) {
  const base = { ...characterMap(env), ...LEGACY_IDS };
  if (!env.CHARACTER_MAP) return base;
  try {
    return { ...base, ...JSON.parse(env.CHARACTER_MAP) };
  } catch (e) {
    return base; // a broken map must not take a route down
  }
}

/** A roster id from the app, or a slug, or anything: one name the bridge knows. */
export function characterIdFor(id, env) {
  const key = String(id || '').trim();
  if (!key) return '';
  const map = mapFor(env);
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
  // Two kinds of caller: the app (BRIDGE_TOKEN, every mailbox) and one agent
  // (its own mailbox token, its own mailbox only). A character token that
  // reaches for another character's mail is refused, not quietly served.
  const auth = authorize(request, env);
  if (auth.denied) return auth.denied;
  const mine = auth.scope === 'character' ? auth.character : '';
  const owns = (character) => !mine || mine === character;
  const forbidden = (asked) => json({ error: 'wrong_mailbox', character: mine, asked }, 403, env);
  const appOnly = () => (mine ? json({ error: 'app_route', character: mine }, 403, env) : null);

  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  /* ---- app: open a conversation -------------------------------------- */
  if (path === '/bridge/session' && method === 'POST') {
    const refused = appOnly();
    if (refused) return refused;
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
    const refused = appOnly();
    if (refused) return refused;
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
    const refused = appOnly();
    if (refused) return refused;
    const messageId = url.searchParams.get('messageId') || '';
    if (!messageId) return badRequest('messageId_required', env);
    const message = await store.getMessage(messageId);
    if (!message) return json({ state: 'gone', reply: null }, 404, env);
    const wait = Number(url.searchParams.get('wait') || 0);
    const reply = message.replied_at ? await store.replyFor(messageId) : await waitFor(() => store.replyFor(messageId), wait);
    if (!reply) {
      return json({ state: 'pending', messageId, character: message.character, messageAt: message.created_at, reply: null }, 200, env);
    }
    return json({
      state: 'ready',
      messageId,
      character: reply.character,
      // From the app's message to the answer: the number that says whether a
      // character is actually on duty, not merely online.
      messageAt: message.created_at,
      answeredAfterMs: reply.created_at - message.created_at,
      reply: { text: reply.text, clipId: reply.clip_id || null, at: reply.created_at }
    }, 200, env);
  }

  /* ---- app: change a character's duty hours ------------------------- */
  if (path === '/bridge/schedule' && method === 'PUT') {
    const refused = appOnly();
    if (refused) return refused;
    const body = await request.json().catch(() => ({}));
    const character = String(body.character || '').trim().toLowerCase();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    const saved = await saveSchedule(character, body, env, store);
    if (saved.error) return badRequest(saved.error, env);
    const seen = await store.agentSeen(character);
    return json({ ...saved, lastSeenAt: seen || null }, 200, env);
  }

  /* ---- agent: pull work -------------------------------------------- */
  if (path === '/bridge/inbox' && method === 'GET') {
    const character = String(url.searchParams.get('character') || '').trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    if (!owns(character)) return forbidden(character);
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
    if (!owns(message.character)) return forbidden(message.character);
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
    const refused = appOnly();
    if (refused) return refused;
    const body = await request.json().catch(() => ({}));
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) return badRequest('sessionId_required', env);
    const session = await store.closeSession(sessionId);
    return json({ ok: !!session, sessionId }, 200, env);
  }

  /* ---- speech: the agent renders, the app fetches ------------------- */
  if (path === '/bridge/clips' && method === 'GET') {
    const character = String(url.searchParams.get('character') || mine).trim();
    if (character && !CHARACTER.test(character)) return badRequest('character_invalid', env);
    if (character && !owns(character)) return forbidden(character);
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
      if (!owns(clip.character)) return forbidden(clip.character);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length) return badRequest('empty_audio', env);
      const mime = request.headers.get('content-type') || 'audio/wav';
      await store.setClipReady({ id, bytes: bytes.buffer, mime });
      return json({ ok: true, clipId: id, bytes: bytes.length }, 200, env);
    }
    const clip = await store.getClip(id);
    if (!clip) return json({ error: 'unknown_clip' }, 404, env);
    if (!owns(clip.character)) return forbidden(clip.character);
    const bytes = toBytes(clip.bytes);
    if (!bytes) return json({ state: 'pending', clipId: id }, 202, env);
    return binary(bytes, clip.mime || 'audio/wav', { 'X-TTS-Provider': 'instinct', 'X-Clip-Id': id }, env);
  }

  /* ---- the monitor: what the character is doing --------------------- */
  if (path === '/bridge/job' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const character = String(body.character || mine).trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    if (!owns(character)) return forbidden(character);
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
    const character = String(url.searchParams.get('character') || mine).trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    if (!owns(character)) return forbidden(character);
    const job = await store.getJob(character);
    return json({ job }, 200, env);
  }

  /* ---- is this character on duty right now? ------------------------- */
  if (path === '/bridge/status' && method === 'GET') {
    const character = String(url.searchParams.get('character') || mine).trim();
    if (!CHARACTER.test(character)) return badRequest('character_required', env);
    if (!owns(character)) return forbidden(character);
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

  /* ---- duty hours: who is supposed to be working right now ---------- */
  if (path === '/bridge/schedule' && method === 'GET') {
    const asked = String(url.searchParams.get('character') || '').trim().toLowerCase();
    if (asked && !CHARACTER.test(asked)) return badRequest('character_invalid', env);
    if (asked && !owns(asked)) return forbidden(asked);
    const saved = await scheduleTable(env, store);
    const states = asked ? saved.filter((state) => state.character === asked) : saved;
    const duty = [];
    for (const state of states) {
      const seen = await store.agentSeen(state.character);
      duty.push({
        ...state,
        lastSeenAt: seen || null,
        // "listening" is the poller's heartbeat: a poll arrived in the last
        // two and a half minutes. Duty hours say when it should be arriving.
        listening: seen > 0 && Date.now() - seen < LISTEN_FRESH_MS
      });
    }
    return json({ timezone: roster(env).timezone, now: Date.now(), duty, paperclipError: paperclipLastError() }, 200, env);
  }

  return json({ error: 'not_found' }, 404, env);
}

/* --------------------------------------------------------------- audio shim */

/**
 * POST /tts keeps its old contract (the app posts text and gets a WAV back),
 * but the bytes now come from Instinct's own voice. No provider is called
 * here, and there is no fallback: if the clip is not rendered in time the
 * answer is an explicit error with the clip id to fetch later.
 */
export async function ttsShim(body, env, store) {
  if ((env.AUDIO_MODE || 'instinct') === 'disabled') {
    return json({ error: 'audio_disabled' }, 503, env);
  }
  const text = speechText(body.text).slice(0, 1200);
  if (!text) return json({ error: 'empty_text' }, 400, env);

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
