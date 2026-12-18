// Thin client for the agent backend (server/worker.js).
//
// The base URL is configuration, not a secret: no keys ever live in this app.
// When it is empty, or the server is down, the app falls back to the local
// brain and the device's own speech synthesis.

// The deployed backend. Overridable per device in Settings for testing.
export const DEFAULT_API = 'https://agents-backend-pz1i.onrender.com';

export function apiBase() {
  try {
    const raw = String(localStorage.getItem('layla.apiBase') || '').trim();
    // An empty saved value used to switch the app off for good: apiBase() returned
    // '' and every request became 'no-server'. An empty field means "the default".
    if (!raw) return DEFAULT_API;
    const clean = raw.replace(/\/+$/, '');
    // A half-typed address saved on the device used to win over the default, and
    // every request went to a host that does not exist ("agents-backend-pz").
    // Only a complete http(s) address is accepted; anything else is the default.
    // a host with a dot, or localhost / an address, for a server on the desk
    const full = /^https?:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+|localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?$/i;
    if (!full.test(clean)) return DEFAULT_API;
    return clean;
  } catch (e) {
    return DEFAULT_API;
  }
}

export function setApiBase(url) {
  try {
    if (url) localStorage.setItem('layla.apiBase', url.replace(/\/+$/, ''));
    else localStorage.setItem('layla.apiBase', '');
  } catch (e) { /* ignore */ }
}

/* The bridge token: the server refuses every data route without it.
 *
 * The app itself is public, so a token compiled into it would not be a secret.
 * It is typed once on the device, or handed over once by opening the app with
 * .../#token=... which stores it and then clears the hash. */
const TOKEN_KEY = 'layla.bridgeToken';

export function bridgeToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}

export function setBridgeToken(value) {
  try {
    const token = String(value || '').trim();
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch (e) { /* ignore */ }
  // a new token is a new question: the next frame request answers it
  screenAuth = 'unknown';
}

/**
 * The agent's live screen, as an image blob.
 *
 * The dashboard's frame endpoint needs its own token, and a token in the public
 * app is not a secret. So the app asks our backend (/frame?slug=...), which holds
 * the token in its environment and returns the bytes. Same auth as every other
 * data route here.
 */
/* Whether this device can read data at all.
 * 'unpaired' means the server answered 401: the token is missing or wrong, and no
 * data route will answer until it is set. The screen uses that to say 'this device
 * is not paired' instead of a calm 'nothing is running' panel, which is a lie. */
let screenAuth = 'unknown';
export function screenAuthState() { return screenAuth; }
export function forgetScreenAuth() { screenAuth = 'unknown'; }

function unpairedError() {
  const e = new Error('unpaired');
  e.unpaired = true;
  e.status = 401;
  return e;
}

export async function fetchAgentScreen(slug) {
  const base = apiBase();
  const s = encodeURIComponent(slug);
  const metaRes = await fetch(base + '/frame?slug=' + s + '&meta=1', { cache: 'no-store', headers: authHeaders() });
  if (metaRes.status === 401) { screenAuth = 'unpaired'; throw unpairedError(); }
  if (!metaRes.ok) throw new Error('meta_' + metaRes.status);
  screenAuth = 'ok';
  const meta = await metaRes.json();
  // a real frame wins; otherwise the last step, so the screen shows work in
  // progress instead of a black rectangle while nothing is being captured
  // A frame that is a few minutes old is still the truth about what the agent last
  // did: show it, with its age, instead of falling back to an empty screen.
  if (meta.has) {
    const imgRes = await fetch(base + '/frame?slug=' + s, { cache: 'no-store', headers: authHeaders() });
    if (imgRes.status === 401) { screenAuth = 'unpaired'; throw unpairedError(); }
    if (imgRes.ok) {
      return {
        kind: 'frame',
        blob: await imgRes.blob(),
        name: meta.name,
        ageMs: meta.ts ? Math.max(0, Date.now() - meta.ts) : 0,
        fresh: !!meta.fresh
      };
    }
  }
  if (meta.step) return { kind: 'step', name: meta.name, step: meta.step };
  return { kind: 'stopped' };
}

/**
 * One authenticated request, to answer 'is this device paired?'.
 * /health is open, so it says nothing about the token; /frame needs it.
 */
export async function checkPairing(slug = 'main', timeoutMs = 60000) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  // The free service sleeps, and its first request after a sleep can take 50 s.
  // A short timeout here would report a healthy server as unreachable.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + '/frame?slug=' + encodeURIComponent(slug) + '&meta=1', {
      cache: 'no-store',
      headers: authHeaders(),
      signal: controller.signal
    });
    if (res.status === 401) { screenAuth = 'unpaired'; return { ok: false, status: 401, error: 'unauthorized' }; }
    if (!res.ok) return { ok: false, status: res.status, error: 'http-' + res.status };
    screenAuth = 'ok';
    const meta = await res.json().catch(() => ({}));
    return { ok: true, status: res.status, meta };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export function authHeaders() {
  const token = bridgeToken();
  return token ? { Authorization: 'Bearer ' + token } : {};
}

function adoptTokenFromUrl() {
  try {
    const m = /[#&]token=([A-Za-z0-9._~-]{8,200})/.exec(location.hash || '');
    if (!m) return false;
    setBridgeToken(m[1]);          // a pairing link always wins over what was saved
    history.replaceState(null, '', location.pathname + location.search);
    return true;
  } catch (e) { return false; }
}

adoptTokenFromUrl();
// Tapping a pairing link while the app is already open only changes the hash, and
// a hash change does not reload the page: the new token would sit in the address
// bar while the old one stayed in use. Adopt it and reload.
window.addEventListener('hashchange', () => {
  if (adoptTokenFromUrl()) location.reload();
});

// The app's avatars are named after their faces; the bridge knows the characters
// by their own slugs. The visible name never changes: only what leaves the phone.
const BRIDGE_SLUG = { layla: 'nour', karim: 'siraj', hala: 'hares' };
export function bridgeSlug(id) {
  const key = String(id || '').trim().toLowerCase();
  return BRIDGE_SLUG[key] || id;
}

async function post(path, body, timeoutMs = 25000) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      return { ok: false, error: (data && data.error) || `http-${res.status}`, status: res.status, data };
    }
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/** The page a browse command asks for, before the text is ready: the monitor can
 *  show the site while she is still reading it. */
export async function browseStartOnServer(message) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/browse-start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ message })
    });
    if (!res.ok) return { ok: false, error: 'http-' + res.status };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

/** The agents' real work state, for the tasks/reports panel and for her answers. */
export async function agentsStatusOnServer() {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/agents-status', { headers: authHeaders(), cache: 'no-store' });
    if (res.status === 401) return { ok: false, error: 'unauthorized', status: 401 };
    if (!res.ok) return { ok: false, error: 'http-' + res.status, status: res.status };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

export async function chatOnServer(payload) {
  const body = payload && payload.character
    ? { ...payload, character: bridgeSlug(payload.character) }
    : payload;
  // The server holds the request while Instinct writes the answer (CHAT_WAIT_MS),
  // and a sleeping free service adds its cold start on top. Giving up at 30 s
  // threw away the message id and turned 'still being written' into 'failed'.
  const r = await post('/chat', body, 75000);
  if (r.ok && r.data && r.data.text) {
    return { ok: true, text: r.data.text, engine: r.data.engine, screen: r.data.screen || null };
  }
  // The character has the message and has not answered yet. That is a wait, not
  // a failure, and it is never a reason to answer in someone else's words.
  if (r.status === 504 && r.data && r.data.error === 'awaiting_instinct') {
    return { ok: false, pending: true, messageId: r.data.messageId, character: r.data.character };
  }
  // The server said no before it even read the message: the link token is missing
  // or stale. That is a setup problem, and the screen has to say so plainly.
  if (r.status === 401) return { ok: false, error: 'unauthorized', status: 401 };
  // A timeout still has an id: the server used our clientId as the message id, so
  // the answer can be collected later instead of the message being lost.
  if (r.error === 'timeout' && payload && payload.clientId) {
    return { ok: false, error: 'timeout', status: 0, clientId: payload.clientId };
  }
  return { ok: false, error: r.error || 'empty', status: r.status };
}

/** The answer to a message that was still being written when the request ended. */
export async function chatReply(messageId) {
  const base = apiBase();
  if (!base || !messageId) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/chat/reply?messageId=' + encodeURIComponent(messageId), {
      cache: 'no-store',
      headers: authHeaders()
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    return {
      ok: true,
      state: data.state || 'pending',
      text: data.text || '',
      character: data.character || '',
      clipId: data.clipId || null
    };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

/** Is this character on duty right now? */
export async function bridgeStatus(character) {
  const base = apiBase();
  if (!base || !character) return { ok: false, error: 'no-character' };
  try {
    const res = await fetch(base + '/bridge/status?character=' + encodeURIComponent(bridgeSlug(character)), {
      cache: 'no-store',
      headers: authHeaders()
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    return { ok: true, live: !!data.live, expiresAt: data.expiresAt || null, pending: Number(data.pending) || 0 };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

// Server audio, cached per device: the same line never crosses the network twice.
const audioCache = new Map();

export async function ttsOnServer({ text, voice, style, gender, characterId = '', timeoutMs = 20000, pendingMs = 360000 }) {
  const key = `${characterId || ''}|${voice || ''}|${gender || ''}|${style || ''}|${text}`;
  const hit = audioCache.get(key);
  if (hit) return { ok: true, buffer: hit.buffer, url: hit.url, provider: 'cache', cached: true };

  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };

  // Instinct renders speech out of band, so /tts answers 504 tts_pending while the
  // clip is being made. Retrying the same request is the wait: the server hands
  // back the finished clip as soon as it exists, keyed by the same words.
  const startedAt = Date.now();
  for (;;) {
    const left = pendingMs - (Date.now() - startedAt);
    if (left <= 0) return { ok: false, error: 'pending-timeout' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, left));
    try {
      const res = await fetch(base + '/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ text, voice, style, gender, characterId: bridgeSlug(characterId) }),
        signal: controller.signal
      });
      if (res.ok) {
        const buffer = await res.arrayBuffer();
        if (!buffer || buffer.byteLength < 800) return { ok: false, error: 'empty-audio' };
        const provider = res.headers.get('X-TTS-Provider') || '';
        if (audioCache.size > 60) audioCache.clear();
        const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
        audioCache.set(key, { buffer, url });
        // `url` keeps older builds of app.js working; `buffer` feeds the new player.
        return { ok: true, buffer, url, provider, cached: false };
      }
      if (res.status === 504) {
        let body = null;
        try { body = await res.json(); } catch (e) { body = null; }
        if (body && body.error === 'tts_pending') {
          const wait = Math.min(5000, Math.max(3000, Number(body.retryAfterMs) || 3000));
          await new Promise((r) => setTimeout(r, wait));
          continue;                      // still rendering: ask again
        }
      }
      return { ok: false, error: `http-${res.status}` };
    } catch (e) {
      const aborted = e && e.name === 'AbortError';
      // a slow attempt is not a failure while there is still time left
      if (aborted && pendingMs - (Date.now() - startedAt) > 1000) continue;
      return { ok: false, error: aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Speech straight off the server as it is generated: raw 16-bit mono PCM, so the
 * first syllable can play while the rest is still being spoken. Nothing waits
 * for a whole file, and nothing falls back to another voice.
 */
export async function ttsStreamOnServer({ text, voice, style, gender, characterId = '' }) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  // A server that takes the connection and then says nothing looks exactly like
  // a frozen spinner. Past twenty seconds the line is given up on, so the app
  // says the voice is not coming instead of waiting forever. The timer stops as
  // soon as the headers arrive: the stream itself is not on a clock.
  const ctrl = new AbortController();
  // Piper renders the whole line before it streams: a measured short sentence took
  // 19.3 s on the free instance, so the old 20 s ceiling cut it off and the app said
  // the voice was not coming.
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    const res = await fetch(base + '/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ text, voice, style, gender, characterId: bridgeSlug(characterId) }),
      signal: ctrl.signal
    });
    if (!res.ok || !res.body) return { ok: false, error: `http-${res.status}`, status: res.status };
    return {
      ok: true,
      sampleRate: Number(res.headers.get('X-Sample-Rate') || 22050),
      provider: res.headers.get('X-TTS-Provider') || '',
      reader: res.body.getReader()
    };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// Which voice the server speaks with. Asked once and remembered: the answer is
// a deployment setting, not something that changes between two lines.
let audioModePromise = null;

export function serverAudioMode() {
  if (audioModePromise) return audioModePromise;
  audioModePromise = (async () => {
    const base = apiBase();
    if (!base) return '';
    // The same rule as the speech call: an answer that never comes is not an
    // answer. After eight seconds the default voice is assumed, and the answer
    // is not remembered, so one slow line does not pin the whole session.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(base + '/health', { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) return '';
      const data = await res.json();
      return String((data && data.audio && data.audio.mode) || '');
    } catch (e) {
      audioModePromise = null;
      return 'instinct';
    } finally {
      clearTimeout(timer);
    }
  })();
  return audioModePromise;
}

/** Wake a sleeping server before the first message needs it. */
export function warmUp() {
  const base = apiBase();
  if (!base) return;
  try {
    fetch(base + '/health', { cache: 'no-store' }).catch(() => {});
  } catch (e) { /* ignore */ }
}

export async function sttOnServer(blob) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  const form = new FormData();
  form.append('audio', blob, 'recording.webm');
  try {
    const res = await fetch(base + '/stt', { method: 'POST', body: form, headers: authHeaders() });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    return { ok: true, text: (data.text || '').trim() };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

export async function health() {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/health');
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

/** What this agent is working on right now, for the monitor in the scene. */
export async function getTask(agentId) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/task?agentId=' + encodeURIComponent(agentId), { cache: 'no-store', headers: authHeaders() });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    return { ok: true, task: data.task };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

/** Real web search on the server, for the monitor in the scene. */
export async function searchWeb(query) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 14000);
    let res;
    try {
      res = await fetch(base + '/screen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ query }),
        cache: 'no-store',
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

/** What the agent is doing right now, in enough detail to draw it on the monitor. */
export async function getActivity(agentId) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  try {
    const res = await fetch(base + '/activity?agentId=' + encodeURIComponent(agentId), { cache: 'no-store', headers: authHeaders() });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const data = await res.json();
    return { ok: true, activity: data.activity || null };
  } catch (e) {
    return { ok: false, error: 'network' };
  }
}

export async function setTask(task) {
  return post('/task', task, 12000);
}
