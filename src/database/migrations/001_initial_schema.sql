CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  alert_email text,
  finops_owner_email text
);

CREATE TABLE services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_team_id uuid NOT NULL REFERENCES teams,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  repo_url text
);

CREATE TABLE environments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL REFERENCES services,
  name text NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  is_temporary boolean NOT NULL DEFAULT false,
  healthcheck_url text,
  heartbeat_timeout_seconds integer NOT NULL DEFAULT 120 CHECK (heartbeat_timeout_seconds > 0),
  last_telemetry_at timestamptz,
  expires_at timestamptz,
  UNIQUE (service_id, name)
);

CREATE TABLE ingest_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment_id uuid NOT NULL REFERENCES environments,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  label text NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment_id uuid NOT NULL REFERENCES environments,
  rule_type text NOT NULL,
  sustained_seconds integer NOT NULL CHECK (sustained_seconds >= 0),
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (environment_id, rule_type),
  UNIQUE (environment_id, id)
);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  environment_id uuid NOT NULL REFERENCES environments,
  rule_id uuid NOT NULL,
  fingerprint text NOT NULL,
  state text NOT NULL CHECK (state IN ('PENDING', 'FIRING', 'RESOLVED')),
  summary text NOT NULL,
  root_cause_hint text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  FOREIGN KEY (environment_id, rule_id) REFERENCES alert_rules (environment_id, id)
);
CREATE UNIQUE INDEX incidents_active_fingerprint ON incidents (fingerprint) WHERE state <> 'RESOLVED';

CREATE TABLE incident_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents,
  event_type text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents,
  event_type text NOT NULL CHECK (event_type IN ('OPENING', 'RECOVERY')),
  notification_key text NOT NULL UNIQUE,
  recipient_email text NOT NULL,
  subject text NOT NULL,
  body_html text NOT NULL,
  body_text text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENDING','SENT','FAILED')),
  attempts integer NOT NULL DEFAULT 0,
  claim_token uuid,
  locked_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  retry_deadline timestamptz NOT NULL DEFAULT (now() + interval '23 hours'),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (incident_id, event_type)
);

CREATE TABLE job_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  schedule_slot timestamptz,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  claim_token uuid,
  locked_until timestamptz,
  run_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  last_error text,
  result jsonb,
  UNIQUE (job_type, schedule_slot),
  CHECK ((status = 'PROCESSING') = (claim_token IS NOT NULL AND locked_until IS NOT NULL))
);
CREATE INDEX job_queue_due ON job_queue (run_at, id) WHERE status IN ('PENDING','PROCESSING');
