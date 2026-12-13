// Thin client for the agent backend (server/worker.js).
//
// The base URL is configuration, not a secret: no keys ever live in this app.
// When it is empty, or the server is down, the app falls back to the local
// brain and the device's own speech synthesis.

// Deployed backend (Render, owner ahmed.lifeendy01). Empty string in
// localStorage disables it and forces the local fallback.
export const DEFAULT_API_BASE = 'https://agents-backend-pz1i.onrender.com';

export function apiBase() {
  try {
    const raw = localStorage.getItem('layla.apiBase');
    const base = raw === null ? DEFAULT_API_BASE : raw;
    return (base || '').replace(/\/+$/, '');
  } catch (e) {
    return DEFAULT_API_BASE;
  }
}

export function setApiBase(url) {
  try {
    if (url) localStorage.setItem('layla.apiBase', url.replace(/\/+$/, ''));
    else localStorage.removeItem('layla.apiBase');
  } catch (e) { /* ignore */ }
}

async function post(path, body, timeoutMs = 25000) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function chatOnServer(payload) {
  const r = await post('/chat', payload, 30000);
  if (!r.ok || !r.data || !r.data.text) return { ok: false, error: r.error || 'empty' };
  return { ok: true, text: r.data.text, engine: r.data.engine };
}

export async function ttsOnServer({ text, voice, lang }) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(base + '/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, lang }),
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `http-${res.status}` };
    const blob = await res.blob();
    if (!blob || blob.size < 1000) return { ok: false, error: 'empty-audio' };
    return { ok: true, url: URL.createObjectURL(blob) };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function sttOnServer(blob) {
  const base = apiBase();
  if (!base) return { ok: false, error: 'no-server' };
  const form = new FormData();
  form.append('audio', blob, 'recording.webm');
  try {
    const res = await fetch(base + '/stt', { method: 'POST', body: form });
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
