CREATE TABLE IF NOT EXISTS twin_run (
  id uuid PRIMARY KEY,
  owner_hash bytea NOT NULL,
  agent_hash bytea NOT NULL,
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS twin_run_expiry ON twin_run(expires_at);
CREATE TABLE IF NOT EXISTS twin_service (
  run_id uuid NOT NULL REFERENCES twin_run(id) ON DELETE CASCADE,
  name text NOT NULL,
  baseline jsonb NOT NULL,
  current_state jsonb NOT NULL,
  PRIMARY KEY (run_id, name)
);
CREATE TABLE IF NOT EXISTS twin_event (
  run_id uuid NOT NULL REFERENCES twin_run(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  generation integer NOT NULL,
  service text NOT NULL,
  entry jsonb NOT NULL,
  PRIMARY KEY (run_id, seq)
);
