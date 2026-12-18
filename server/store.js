// Mailbox state for the Instinct bridge.
//
// Two implementations behind one interface:
//   memoryStore()  in-process, used by the Render entry point and by tests
//   d1Store(db)    Cloudflare D1, the one that survives a restart
//
// The bridge only ever talks to this interface, so the storage decision can
// change without touching the protocol.

// A delivered message is only out on loan: if the agent that took it dies before it
// answers, the message returns to the inbox by itself. Without this, one crash
// loses the user's message for good and the app just waits.
export const LEASE_MS = 120 * 1000;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  character TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  character TEXT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  replied_at INTEGER
);
CREATE INDEX IF NOT EXISTS messages_inbox ON messages (character, delivered_at);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  character TEXT NOT NULL,
  text TEXT NOT NULL,
  clip_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS replies_message ON replies (message_id);
CREATE TABLE IF NOT EXISTS clips (
  id TEXT PRIMARY KEY,
  character TEXT NOT NULL,
  text TEXT NOT NULL,
  voice TEXT,
  style TEXT,
  hash TEXT NOT NULL,
  status TEXT NOT NULL,
  mime TEXT,
  bytes BLOB,
  attempts INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  ready_at INTEGER
);
CREATE INDEX IF NOT EXISTS clips_hash ON clips (hash);
CREATE INDEX IF NOT EXISTS clips_status ON clips (status, character);
CREATE TABLE IF NOT EXISTS agent_seen (
  character TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  character TEXT PRIMARY KEY,
  session_id TEXT,
  title TEXT,
  status TEXT,
  detail TEXT,
  progress INTEGER,
  updated_at INTEGER NOT NULL
);
`;

export const DAY = 24 * 3600 * 1000;

function expired(session, at) {
  return !session || session.closed_at || session.expires_at <= at;
}

/* --------------------------------------------------------------- in memory */

export function memoryStore() {
  const sessions = new Map();
  const messages = new Map();
  const replies = new Map();
  const clips = new Map();
  const jobs = new Map();
  const seen = new Map();

  return {
    kind: 'memory',
    async init() {},

    async createSession({ id, character, ttlMs }) {
      const at = Date.now();
      const session = { id, character, created_at: at, expires_at: at + ttlMs, closed_at: null };
      sessions.set(id, session);
      return session;
    },
    async getSession(id) {
      return sessions.get(id) || null;
    },
    async touchSession(id, ttlMs) {
      const s = sessions.get(id);
      if (!s) return null;
      s.expires_at = Date.now() + ttlMs;
      return s;
    },
    async closeSession(id) {
      const s = sessions.get(id);
      if (s) s.closed_at = Date.now();
      return s || null;
    },
    async liveSessionOf(character) {
      const at = Date.now();
      const live = [...sessions.values()].filter((s) => s.character === character && !expired(s, at));
      return live.sort((a, b) => b.created_at - a.created_at)[0] || null;
    },
    async liveSessions(character) {
      const at = Date.now();
      return [...sessions.values()].filter((s) => s.character === character && !expired(s, at)).length;
    },

    async addMessage({ id, sessionId, character, text, kind }) {
      if (messages.has(id)) return messages.get(id);
      const row = { id, session_id: sessionId, character, text, kind: kind || 'chat', created_at: Date.now(), delivered_at: null, replied_at: null };
      messages.set(id, row);
      return row;
    },
    async getMessage(id) {
      return messages.get(id) || null;
    },
    async claimMessages({ character, sessionId, limit = 5 }) {
      const out = [];
      for (const row of [...messages.values()].sort((a, b) => a.created_at - b.created_at)) {
        if (out.length >= limit) break;
        if (row.character !== character || row.replied_at) continue;
        // an unexpired lease means somebody is still working on it
        if (row.delivered_at && row.delivered_at + LEASE_MS > Date.now()) continue;
        if (sessionId && row.session_id !== sessionId) continue;
        row.delivered_at = Date.now();
        out.push(row);
      }
      return out;
    },
    async countPending(character) {
      const now = Date.now();
      return [...messages.values()]
        .filter((r) => r.character === character && !r.replied_at
          && (!r.delivered_at || r.delivered_at + LEASE_MS < now)).length;
    },
    async markReplied(messageId) {
      const row = messages.get(messageId);
      if (row) row.replied_at = Date.now();
    },

    async addReply({ id, messageId, sessionId, character, text, clipId }) {
      const row = { id, message_id: messageId, session_id: sessionId, character, text, clip_id: clipId || null, created_at: Date.now() };
      replies.set(id, row);
      const m = messages.get(messageId);
      if (m) m.replied_at = row.created_at;
      return row;
    },
    async replyFor(messageId) {
      for (const row of replies.values()) if (row.message_id === messageId) return row;
      return null;
    },

    async putClip({ id, character, text, voice, style, hash }) {
      const existing = [...clips.values()].find((c) => c.hash === hash);
      if (existing) return existing;
      const row = { id, character, text, voice: voice || '', style: style || '', hash, status: 'pending', mime: null, bytes: null, attempts: 0, created_at: Date.now(), ready_at: null };
      clips.set(id, row);
      return row;
    },
    async clipByHash(hash) {
      return [...clips.values()].find((c) => c.hash === hash) || null;
    },
    async getClip(id) {
      return clips.get(id) || null;
    },
    async setClipReady({ id, bytes, mime }) {
      const row = clips.get(id);
      if (!row) return null;
      row.bytes = bytes;
      row.mime = mime || 'audio/wav';
      row.status = 'ready';
      row.ready_at = Date.now();
      return row;
    },
    async pendingClips({ character, limit = 3 }) {
      return [...clips.values()]
        .filter((c) => c.status === 'pending' && (!character || c.character === character))
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, limit);
    },

    async touchAgent(character) {
      seen.set(character, Date.now());
    },
    async agentSeen(character) {
      return seen.get(character) || 0;
    },

    async setJob({ character, sessionId, title, status, detail, progress }) {
      const prev = jobs.get(character) || { character, title: '', status: 'ready', detail: '', progress: 0 };
      const row = {
        ...prev,
        session_id: sessionId || prev.session_id || null,
        title: title != null ? title : prev.title,
        status: status || prev.status,
        detail: detail != null ? detail : prev.detail,
        progress: progress != null ? progress : prev.progress,
        updated_at: Date.now()
      };
      jobs.set(character, row);
      return row;
    },
    async getJob(character) {
      return jobs.get(character) || null;
    },
    async allJobs() {
      return [...jobs.values()];
    },

    async prune() {
      const at = Date.now();
      for (const [id, s] of sessions) if (s.expires_at < at - DAY) sessions.delete(id);
      for (const [id, m] of messages) if (m.created_at < at - DAY) messages.delete(id);
      for (const [id, r] of replies) if (r.created_at < at - DAY) replies.delete(id);
      for (const [id, c] of clips) if (c.created_at < at - 7 * DAY) clips.delete(id);
    }
  };
}

/* ------------------------------------------------------------- cloudflare */

export function d1Store(db) {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const all = (sql, ...args) => db.prepare(sql).bind(...args).all().then((r) => (r && r.results) || []);

  return {
    kind: 'd1',
    async init() {
      for (const statement of SCHEMA.split(';')) {
        const sql = statement.trim();
        if (sql) await db.prepare(sql).run();
      }
      // CREATE TABLE IF NOT EXISTS will not add a column to a table that is
      // already there, so an existing database is brought up to date here.
      try {
        await db.prepare('ALTER TABLE clips ADD COLUMN style TEXT').run();
      } catch (e) { /* already present */ }
    },

    async createSession({ id, character, ttlMs }) {
      const at = Date.now();
      await run('INSERT INTO sessions (id, character, created_at, expires_at) VALUES (?, ?, ?, ?)', id, character, at, at + ttlMs);
      return { id, character, created_at: at, expires_at: at + ttlMs, closed_at: null };
    },
    getSession: (id) => first('SELECT * FROM sessions WHERE id = ?', id),
    async touchSession(id, ttlMs) {
      await run('UPDATE sessions SET expires_at = ? WHERE id = ?', Date.now() + ttlMs, id);
      return this.getSession(id);
    },
    async closeSession(id) {
      await run('UPDATE sessions SET closed_at = ? WHERE id = ?', Date.now(), id);
      return this.getSession(id);
    },
    liveSessionOf: (character) => first('SELECT * FROM sessions WHERE character = ? AND closed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1', character, Date.now()),
    async liveSessions(character) {
      const row = await first('SELECT COUNT(*) AS n FROM sessions WHERE character = ? AND closed_at IS NULL AND expires_at > ?', character, Date.now());
      return Number((row && row.n) || 0);
    },

    async addMessage({ id, sessionId, character, text, kind }) {
      await run('INSERT OR IGNORE INTO messages (id, session_id, character, text, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, sessionId, character, text, kind || 'chat', Date.now());
      return this.getMessage(id);
    },
    getMessage: (id) => first('SELECT * FROM messages WHERE id = ?', id),
    async claimMessages({ character, sessionId, limit = 5 }) {
      const at = Date.now();
      // No reply, and either never delivered or its lease ran out.
      const rows = await all(
        'SELECT * FROM messages WHERE character = ? AND replied_at IS NULL AND (delivered_at IS NULL OR delivered_at < ?) AND (? = \'\' OR session_id = ?) ORDER BY created_at LIMIT ?',
        character, at - LEASE_MS, sessionId || '', sessionId || '', limit);
      const claimed = [];
      for (const row of rows) {
        const res = await run('UPDATE messages SET delivered_at = ? WHERE id = ? AND replied_at IS NULL', at, row.id);
        if (res && res.meta && res.meta.changes) claimed.push({ ...row, delivered_at: at });
      }
      return claimed;
    },
    async countPending(character) {
      const row = await first('SELECT COUNT(*) AS n FROM messages WHERE character = ? AND replied_at IS NULL AND (delivered_at IS NULL OR delivered_at < ?)', character, Date.now() - LEASE_MS);
      return Number((row && row.n) || 0);
    },
    async markReplied(messageId) {
      await run('UPDATE messages SET replied_at = ? WHERE id = ?', Date.now(), messageId);
    },

    async addReply({ id, messageId, sessionId, character, text, clipId }) {
      const at = Date.now();
      await run('INSERT INTO replies (id, message_id, session_id, character, text, clip_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, messageId, sessionId, character, text, clipId || null, at);
      await run('UPDATE messages SET replied_at = ? WHERE id = ?', at, messageId);
      return this.replyFor(messageId);
    },
    replyFor: (messageId) => first('SELECT * FROM replies WHERE message_id = ? ORDER BY created_at LIMIT 1', messageId),

    async putClip({ id, character, text, voice, style, hash }) {
      const existing = await first('SELECT * FROM clips WHERE hash = ? ORDER BY created_at LIMIT 1', hash);
      if (existing) return existing;
      await run('INSERT OR IGNORE INTO clips (id, character, text, voice, style, hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, \'pending\', ?)',
        id, character, text, voice || '', style || '', hash, Date.now());
      return this.getClip(id);
    },
    clipByHash: (hash) => first('SELECT * FROM clips WHERE hash = ? ORDER BY created_at LIMIT 1', hash),
    getClip: (id) => first('SELECT * FROM clips WHERE id = ?', id),
    async setClipReady({ id, bytes, mime }) {
      await run('UPDATE clips SET bytes = ?, mime = ?, status = \'ready\', ready_at = ? WHERE id = ?',
        bytes, mime || 'audio/wav', Date.now(), id);
      return this.getClip(id);
    },
    async pendingClips({ character, limit = 3 }) {
      return all('SELECT id, character, text, voice, style, created_at FROM clips WHERE status = \'pending\' AND (? = \'\' OR character = ?) ORDER BY created_at LIMIT ?',
        character || '', character || '', limit);
    },

    async touchAgent(character) {
      await run('INSERT INTO agent_seen (character, last_seen) VALUES (?, ?) '
        + 'ON CONFLICT(character) DO UPDATE SET last_seen = excluded.last_seen', character, Date.now());
    },
    async agentSeen(character) {
      const row = await first('SELECT last_seen FROM agent_seen WHERE character = ?', character);
      return Number((row && row.last_seen) || 0);
    },

    async setJob({ character, sessionId, title, status, detail, progress }) {
      const prev = await this.getJob(character);
      const row = {
        character,
        session_id: sessionId || (prev && prev.session_id) || null,
        title: title != null ? title : (prev ? prev.title : ''),
        status: status || (prev ? prev.status : 'ready'),
        detail: detail != null ? detail : (prev ? prev.detail : ''),
        progress: progress != null ? progress : (prev ? prev.progress : 0),
        updated_at: Date.now()
      };
      await run('INSERT INTO jobs (character, session_id, title, status, detail, progress, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(character) DO UPDATE SET session_id = excluded.session_id, title = excluded.title, status = excluded.status, '
        + 'detail = excluded.detail, progress = excluded.progress, updated_at = excluded.updated_at',
        row.character, row.session_id, row.title, row.status, row.detail, row.progress, row.updated_at);
      return row;
    },
    getJob: (character) => first('SELECT * FROM jobs WHERE character = ?', character),
    allJobs: () => all('SELECT * FROM jobs'),

    async prune() {
      const at = Date.now();
      await run('DELETE FROM sessions WHERE expires_at < ?', at - DAY);
      await run('DELETE FROM messages WHERE created_at < ?', at - DAY);
      await run('DELETE FROM replies WHERE created_at < ?', at - DAY);
      await run('DELETE FROM clips WHERE created_at < ?', at - 7 * DAY);
      await run('DELETE FROM agent_seen WHERE last_seen < ?', at - DAY);
    }
  };
}
