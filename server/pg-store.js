// Mailbox state in Postgres, behind the same interface as memoryStore and d1Store.
//
// Why Postgres: the bridge has to survive a deploy, a crash and a restart, and a
// free Render Postgres is deleted after 30 days. A free Postgres elsewhere
// (Neon and friends) outlives the service, so the mailbox is not tied to it.
//
// Claiming a message is one statement: the outer UPDATE re-checks
// `delivered_at IS NULL` under the row lock, so two pollers of the same
// character can never be handed the same message (Postgres READ COMMITTED).

export const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  character TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  closed_at BIGINT
);
CREATE INDEX IF NOT EXISTS sessions_character ON sessions (character, expires_at);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  character TEXT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT,
  created_at BIGINT NOT NULL,
  delivered_at BIGINT,
  replied_at BIGINT
);
CREATE INDEX IF NOT EXISTS messages_inbox ON messages (character, delivered_at);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  character TEXT NOT NULL,
  text TEXT NOT NULL,
  clip_id TEXT,
  created_at BIGINT NOT NULL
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
  bytes BYTEA,
  attempts INTEGER DEFAULT 0,
  created_at BIGINT NOT NULL,
  ready_at BIGINT
);
CREATE INDEX IF NOT EXISTS clips_hash ON clips (hash);
CREATE INDEX IF NOT EXISTS clips_status ON clips (status, character);
CREATE TABLE IF NOT EXISTS character_schedule (
  character TEXT PRIMARY KEY,
  days TEXT NOT NULL,
  from_time TEXT NOT NULL,
  to_time TEXT NOT NULL,
  always BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_seen (
  character TEXT PRIMARY KEY,
  last_seen BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  character TEXT PRIMARY KEY,
  session_id TEXT,
  title TEXT,
  status TEXT,
  detail TEXT,
  progress INTEGER,
  updated_at BIGINT NOT NULL
);
`;

const DAY = 24 * 3600 * 1000;

export function pgStore(pool) {
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const one = async (sql, args) => (await q(sql, args))[0] || null;

  return {
    kind: 'postgres',
    async init() {
      await pool.query(PG_SCHEMA);
    },

    async createSession({ id, character, ttlMs }) {
      const at = Date.now();
      await q('INSERT INTO sessions (id, character, created_at, expires_at) VALUES ($1, $2, $3, $4)',
        [id, character, at, at + ttlMs]);
      return { id, character, created_at: at, expires_at: at + ttlMs, closed_at: null };
    },
    getSession: (id) => one('SELECT * FROM sessions WHERE id = $1', [id]),
    async touchSession(id, ttlMs) {
      await q('UPDATE sessions SET expires_at = $1 WHERE id = $2', [Date.now() + ttlMs, id]);
      return this.getSession(id);
    },
    async closeSession(id) {
      await q('UPDATE sessions SET closed_at = $1 WHERE id = $2', [Date.now(), id]);
      return this.getSession(id);
    },
    liveSessionOf: (character) => one(
      'SELECT * FROM sessions WHERE character = $1 AND closed_at IS NULL AND expires_at > $2 ORDER BY created_at DESC LIMIT 1',
      [character, Date.now()]),
    async liveSessions(character) {
      const row = await one('SELECT COUNT(*)::int AS n FROM sessions WHERE character = $1 AND closed_at IS NULL AND expires_at > $2',
        [character, Date.now()]);
      return Number((row && row.n) || 0);
    },

    async addMessage({ id, sessionId, character, text, kind }) {
      await q('INSERT INTO messages (id, session_id, character, text, kind, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING',
        [id, sessionId, character, text, kind || 'chat', Date.now()]);
      return this.getMessage(id);
    },
    getMessage: (id) => one('SELECT * FROM messages WHERE id = $1', [id]),
    async claimMessages({ character, sessionId, limit = 5 }) {
      return q(
        `UPDATE messages SET delivered_at = $2
           WHERE id IN (
             SELECT id FROM messages
              WHERE character = $1 AND delivered_at IS NULL AND ($3 = '' OR session_id = $3)
              ORDER BY created_at
              LIMIT $4)
         RETURNING *`,
        [character, Date.now(), sessionId || '', limit]);
    },
    async countPending(character) {
      const row = await one('SELECT COUNT(*)::int AS n FROM messages WHERE character = $1 AND delivered_at IS NULL', [character]);
      return Number((row && row.n) || 0);
    },
    async markReplied(messageId) {
      await q('UPDATE messages SET replied_at = $1 WHERE id = $2', [Date.now(), messageId]);
    },

    async addReply({ id, messageId, sessionId, character, text, clipId }) {
      const at = Date.now();
      await q('INSERT INTO replies (id, message_id, session_id, character, text, clip_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, messageId, sessionId, character, text, clipId || null, at]);
      await q('UPDATE messages SET replied_at = $1 WHERE id = $2', [at, messageId]);
      return this.replyFor(messageId);
    },
    replyFor: (messageId) => one('SELECT * FROM replies WHERE message_id = $1 ORDER BY created_at LIMIT 1', [messageId]),

    async putClip({ id, character, text, voice, style, hash }) {
      const existing = await one('SELECT * FROM clips WHERE hash = $1 ORDER BY created_at LIMIT 1', [hash]);
      if (existing) return existing;
      await q('INSERT INTO clips (id, character, text, voice, style, hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, \'pending\', $7) ON CONFLICT (id) DO NOTHING',
        [id, character, text, voice || '', style || '', hash, Date.now()]);
      return this.getClip(id);
    },
    clipByHash: (hash) => one('SELECT * FROM clips WHERE hash = $1 ORDER BY created_at LIMIT 1', [hash]),
    getClip: (id) => one('SELECT * FROM clips WHERE id = $1', [id]),
    async setClipReady({ id, bytes, mime }) {
      const buf = bytes ? Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes) : null;
      await q('UPDATE clips SET bytes = $1, mime = $2, status = \'ready\', ready_at = $3 WHERE id = $4',
        [buf, mime || 'audio/wav', Date.now(), id]);
      return this.getClip(id);
    },
    async pendingClips({ character, limit = 3 }) {
      return q('SELECT id, character, text, voice, style, created_at FROM clips WHERE status = \'pending\' AND ($1 = \'\' OR character = $1) ORDER BY created_at LIMIT $2',
        [character || '', limit]);
    },

    async touchAgent(character) {
      await q('INSERT INTO agent_seen (character, last_seen) VALUES ($1, $2) ON CONFLICT (character) DO UPDATE SET last_seen = EXCLUDED.last_seen',
        [character, Date.now()]);
    },
    async agentSeen(character) {
      const row = await one('SELECT last_seen FROM agent_seen WHERE character = $1', [character]);
      return Number((row && row.last_seen) || 0);
    },
    // Times only, never text: the public status page shows when the bridge
    // last took a message and last handed back an answer.
    async lastActivity() {
      const row = await one(`SELECT
          (SELECT MAX(created_at) FROM messages) AS last_message,
          (SELECT MAX(created_at) FROM replies) AS last_reply`);
      return {
        lastMessageAt: Number((row && row.last_message) || 0) || null,
        lastReplyAt: Number((row && row.last_reply) || 0) || null
      };
    },

    async seenTable() {
      return q('SELECT character, last_seen FROM agent_seen');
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
      await q(`INSERT INTO jobs (character, session_id, title, status, detail, progress, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (character) DO UPDATE SET session_id = EXCLUDED.session_id, title = EXCLUDED.title,
                 status = EXCLUDED.status, detail = EXCLUDED.detail, progress = EXCLUDED.progress, updated_at = EXCLUDED.updated_at`,
        [row.character, row.session_id, row.title, row.status, row.detail, row.progress, row.updated_at]);
      return row;
    },
    getJob: (character) => one('SELECT * FROM jobs WHERE character = $1', [character]),
    allJobs: () => q('SELECT * FROM jobs'),

    async listSchedules() {
      const { rows } = await pool.query(
        'SELECT character, days, from_time, to_time, always FROM character_schedule'
      );
      return rows.map((row) => ({
        character: row.character,
        days: String(row.days || '').split(',').filter(Boolean),
        from: row.from_time,
        to: row.to_time,
        always: Boolean(row.always)
      }));
    },

    async saveSchedule({ character, days, from, to, always, updatedAt }) {
      await pool.query(
        `INSERT INTO character_schedule (character, days, from_time, to_time, always, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (character) DO UPDATE SET
           days = EXCLUDED.days, from_time = EXCLUDED.from_time,
           to_time = EXCLUDED.to_time, always = EXCLUDED.always,
           updated_at = EXCLUDED.updated_at`,
        [character, (days || []).join(','), from, to, Boolean(always), updatedAt || Date.now()]
      );
    },

    async deleteSchedulesExcept(prefix, keep) {
      const list = Array.isArray(keep) ? keep : [];
      await pool.query(
        'DELETE FROM character_schedule WHERE character LIKE $1 AND NOT (character = ANY($2))',
        [String(prefix || '') + '%', list]
      );
    },

    async prune() {
      const at = Date.now();
      await q('DELETE FROM sessions WHERE expires_at < $1', [at - DAY]);
      await q('DELETE FROM messages WHERE created_at < $1', [at - DAY]);
      await q('DELETE FROM replies WHERE created_at < $1', [at - DAY]);
      await q('DELETE FROM clips WHERE created_at < $1', [at - 7 * DAY]);
      await q('DELETE FROM agent_seen WHERE last_seen < $1', [at - DAY]);
    }
  };
}
