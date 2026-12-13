// js/audiocache.js — keeps generated speech on the device, keyed by the words.
//
// No dependencies. No build step. Plain ES module. New file.
//
// Why: every free-form reply is an LLM call plus a TTS call on the server, and
// the same replies come back over and over ("تمام", "لحظة", "مش لاقي حاجة").
// With this, the second time a line is spoken it costs nothing, plays instantly
// and works offline. The fixed phrase files under assets/audio/ are untouched;
// this is for the replies that come back from the server.
//
// Usage (js/app.js or js/chat.js, wherever the reply's audio is fetched):
//
//   import { AudioCache } from './audiocache.js';
//
//   const speech = new AudioCache({ max: 150 });   // once, at module level
//
//   // where the server's audio URL/bytes arrive:
//   const buf = await speech.getOrFetch(agent.id, replyText, audioUrl);
//   if (buf) player.playArrayBuffer(buf);          // Player already takes this
//   else speechSynthesis.speak(new SpeechSynthesisUtterance(replyText));
//
// The key is the voice plus the text, normalised, so " تمام " and "تمام" are the
// same entry, and the same line spoken by two agents is two entries.
//
// Behaviour when the browser has no Cache Storage (private mode, old Safari,
// http on a LAN): every method degrades to a pass-through - get() returns null,
// put() returns false, getOrFetch() still returns the bytes it fetched. Callers
// never need to branch on support.

const ORIGIN = 'https://audio-cache.invalid';   // never resolved; just a key space
const DEFAULT_MAX = 150;                        // entries
const DEFAULT_MAX_BYTES = 40 * 1024 * 1024;     // 40 MB, about 10 minutes of speech

/** Trim, collapse runs of whitespace, normalise. Two spellings, one key. */
export function normalizeText(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')   // zero-width junk
    .replace(/\s+/g, ' ')
    .trim();
}

/** SHA-256 when the browser has it, FNV-1a otherwise. Both are stable. */
async function hashOf(value) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) {
    try {
      const digest = await subtle.digest('SHA-256', new TextEncoder().encode(value));
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { /* fall through */ }
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
}

/** Any of ArrayBuffer / typed array / DataView -> a plain ArrayBuffer. */
function toArrayBuffer(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  return value;
}

export class AudioCache {
  /**
   * @param {object} [opts]
   * @param {string} [opts.name]      cache bucket name; bump it to invalidate everything
   * @param {number} [opts.max]       maximum entries kept
   * @param {number} [opts.maxBytes]  maximum total bytes kept
   * @param {function} [opts.fetch]   fetch implementation, for tests
   */
  constructor(opts = {}) {
    this.name = opts.name || 'agent-speech-v1';
    this.max = opts.max == null ? DEFAULT_MAX : opts.max;
    this.maxBytes = opts.maxBytes == null ? DEFAULT_MAX_BYTES : opts.maxBytes;
    this.fetchImpl = opts.fetch || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.cache = null;
    this._opening = null;
    this._keyChain = new Map();   // voice|text -> key url, avoids re-hashing
  }

  /** True when a real cache is behind this instance. */
  get available() {
    return !!this.cache;
  }

  /** Open the bucket. Safe to call many times; resolves to the instance. */
  async init() {
    if (this.cache) return this;
    if (this._opening) return this._opening;
    this._opening = (async () => {
      try {
        if (typeof caches === 'undefined') return this;
        this.cache = await caches.open(this.name);
      } catch (e) {
        this.cache = null;   // private mode, quota refusal, no API: stay a pass-through
      }
      return this;
    })();
    return this._opening;
  }

  /** The cache key for one line. Public so callers can log or pre-warm it. */
  async key(voice, text) {
    const v = String(voice || 'default');
    const t = normalizeText(text);
    const memo = v + '\u0000' + t;
    const known = this._keyChain.get(memo);
    if (known) return known;
    const url = ORIGIN + '/' + encodeURIComponent(v) + '/' + (await hashOf(v + '\u0000' + t));
    if (this._keyChain.size > 500) this._keyChain.clear();   // keep it bounded
    this._keyChain.set(memo, url);
    return url;
  }

  /** Bytes for this line, or null. */
  async get(voice, text) {
    await this.init();
    if (!this.cache) return null;
    try {
      const url = await this.key(voice, text);
      const hit = await this.cache.match(url, { ignoreVary: true });
      if (!hit) return null;
      return await hit.arrayBuffer();
    } catch (e) {
      return null;
    }
  }

  async has(voice, text) {
    await this.init();
    if (!this.cache) return false;
    try {
      return !!(await this.cache.match(await this.key(voice, text), { ignoreVary: true }));
    } catch (e) {
      return false;
    }
  }

  /** Store one line. Returns false when it could not be stored. */
  async put(voice, text, buffer) {
    await this.init();
    if (!this.cache || !buffer) return false;
    try {
      const url = await this.key(voice, text);
      const body = toArrayBuffer(buffer);
      const bytes = body.byteLength;
      const response = new Response(body, {
        headers: {
          'content-type': 'audio/mp4',
          'x-cached-at': String(Date.now()),
          'x-bytes': String(bytes)
        }
      });
      await this.cache.put(url, response);
      await this.prune();
      return true;
    } catch (e) {
      // Quota: free the oldest half and try once more.
      try {
        await this.prune({ aggressive: true });
        const url = await this.key(voice, text);
        const body = toArrayBuffer(buffer);
        await this.cache.put(url, new Response(body, {
          headers: {
            'content-type': 'audio/mp4',
            'x-cached-at': String(Date.now()),
            'x-bytes': String(body.byteLength)
          }
        }));
        return true;
      } catch (e2) {
        return false;
      }
    }
  }

  /**
   * Cache-first fetch. The one call most callers need.
   * @param {string} voice  agent id (a voice can differ per agent)
   * @param {string} text   the exact words, for the key
   * @param {string} url    where to download them from when not cached
   * @returns {Promise<ArrayBuffer|null>}
   */
  async getOrFetch(voice, text, url, opts = {}) {
    const hit = await this.get(voice, text);
    if (hit) return hit;
    if (!url || !this.fetchImpl) return null;
    try {
      const res = await this.fetchImpl(url, { signal: opts.signal });
      if (!res || !res.ok) return null;
      const buf = await res.arrayBuffer();
      await this.put(voice, text, buf);
      return buf;
    } catch (e) {
      return null;
    }
  }

  /** Drop the oldest entries until the cache fits its limits. */
  async prune(opts = {}) {
    await this.init();
    if (!this.cache) return 0;
    let removed = 0;
    try {
      const requests = await this.cache.keys();
      const entries = [];
      for (const req of requests) {
        const res = await this.cache.match(req, { ignoreVary: true });
        if (!res) continue;
        entries.push({
          req,
          at: Number(res.headers.get('x-cached-at')) || 0,
          bytes: Number(res.headers.get('x-bytes')) || 0
        });
      }
      entries.sort((a, b) => a.at - b.at);   // oldest first

      const maxEntries = opts.aggressive ? Math.floor(this.max / 2) : this.max;
      const maxBytes = opts.aggressive ? Math.floor(this.maxBytes / 2) : this.maxBytes;
      let totalBytes = entries.reduce((s, e) => s + e.bytes, 0);

      while (entries.length > 0 && (entries.length > maxEntries || totalBytes > maxBytes)) {
        const oldest = entries.shift();
        if (await this.cache.delete(oldest.req)) {
          totalBytes -= oldest.bytes;
          removed++;
        }
      }
    } catch (e) { /* a broken cache is not worth a crash */ }
    return removed;
  }

  /** Entries and bytes currently stored. Best effort; 0s when unavailable. */
  async stats() {
    await this.init();
    if (!this.cache) return { entries: 0, bytes: 0, available: false };
    try {
      const requests = await this.cache.keys();
      let bytes = 0;
      for (const req of requests) {
        const res = await this.cache.match(req, { ignoreVary: true });
        if (res) bytes += Number(res.headers.get('x-bytes')) || 0;
      }
      return { entries: requests.length, bytes, available: true };
    } catch (e) {
      return { entries: 0, bytes: 0, available: false };
    }
  }

  /** Forget everything. */
  async clear() {
    await this.init();
    this._keyChain.clear();
    if (!this.cache) return false;
    try {
      return await caches.delete(this.name);
    } catch (e) {
      return false;
    } finally {
      this.cache = null;
      this._opening = null;
    }
  }
}

export default AudioCache;
