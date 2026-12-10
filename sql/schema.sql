CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  duration_seconds DOUBLE PRECISION NOT NULL,
  url TEXT,
  recording_url TEXT,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  ical_uid TEXT,
  attendees JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  transcript JSONB,
  insights JSONB,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS action_items (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  id BIGINT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  assignee_name TEXT,
  assignee_email TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'DONE')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (meeting_id, id)
);

CREATE INDEX IF NOT EXISTS idx_action_items_status
  ON action_items (status);
