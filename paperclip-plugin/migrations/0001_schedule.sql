CREATE TABLE IF NOT EXISTS plugin_instinct_bridge_a6fe7fd95e.instinct_agent_schedule (
  agent_id TEXT PRIMARY KEY,
  days TEXT NOT NULL,
  from_time TEXT NOT NULL,
  to_time TEXT NOT NULL,
  always BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);
