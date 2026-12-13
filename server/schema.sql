-- The bridge mailbox. Apply with:
--   wrangler d1 execute agents-bridge --remote --file schema.sql
-- store.js applies the same statements on first use, so this file is the
-- readable copy of the schema rather than the only path to it.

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
