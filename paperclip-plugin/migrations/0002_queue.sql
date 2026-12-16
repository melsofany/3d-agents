CREATE TABLE IF NOT EXISTS plugin_instinct_bridge_a6fe7fd95e.instinct_queue (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reply TEXT,
  created_at BIGINT NOT NULL,
  replied_at BIGINT
);
CREATE INDEX IF NOT EXISTS instinct_queue_agent_status ON plugin_instinct_bridge_a6fe7fd95e.instinct_queue (agent_id, status);
