// Shared HTTP helpers for the agent backend.
//
// The CORS policy, the JSON envelope and the token gate live in one place so
// the legacy routes and the Instinct bridge cannot drift apart.

export function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Bridge-Token',
    'Access-Control-Expose-Headers': 'X-TTS-Provider, X-TTS-Cache, X-TTS-Model, X-TTS-Voice, X-TTS-Fallback, X-Clip-Id',
    'Access-Control-Max-Age': '86400'
  };
}

export function json(body, status, env) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(env) }
  });
}

export function binary(bytes, type, extra, env) {
  return new Response(bytes, {
    headers: {
      'Content-Type': type || 'application/octet-stream',
      'Content-Length': String(bytes.byteLength ?? bytes.length ?? 0),
      'Cache-Control': 'no-store',
      ...(extra || {}),
      ...cors(env)
    }
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function uid(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/** FNV-1a over the text: the same line always maps to the same clip. */
export function hashText(text) {
  const s = String(text || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0') + '-' + s.length;
}

/** Constant-time-ish compare so a token guess cannot be timed. */
function sameSecret(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length || !x.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export function presentedToken(request) {
  const auth = request.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return request.headers.get('x-bridge-token') || '';
}

/**
 * The gate. With no BRIDGE_TOKEN configured nothing is served: a public app
 * that answers anyone is the thing this exists to stop, so it fails closed.
 */
export function requireAuth(request, env) {
  // BRIDGE_TOKEN may hold more than one token, comma separated. Rotating the
  // token used to sign every device out at once, and the device has no way to
  // learn the new one: an old token stays valid until it is dropped from here.
  const accepted = String(env.BRIDGE_TOKEN || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!accepted.length) return json({ error: 'bridge_token_not_configured' }, 503, env);
  const presented = presentedToken(request);
  for (const token of accepted) {
    if (sameSecret(presented, token)) return null;
  }
  return json({ error: 'unauthorized' }, 401, env);
}
