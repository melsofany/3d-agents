CREATE TABLE IF NOT EXISTS instinct_agent_schedule (
  agent_id TEXT PRIMARY KEY,
  days TEXT NOT NULL,
  from_time TEXT NOT NULL,
  to_time TEXT NOT NULL,
  always BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);
