CREATE TABLE rule_states (
  rule_id uuid PRIMARY KEY REFERENCES alert_rules ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('OK', 'PENDING', 'FIRING')),
  pending_since timestamptz,
  last_checked_at timestamptz NOT NULL,
  last_detail text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

UPDATE alert_rules SET sustained_seconds = 0 WHERE rule_type = 'COLLECTOR_SILENT';
ALTER TABLE alert_rules ADD CONSTRAINT collector_silence_has_no_extra_delay
  CHECK (rule_type <> 'COLLECTOR_SILENT' OR sustained_seconds = 0);

-- A slot advances only when its work commits. Downtime is recorded as a range
-- so restarting after a long break never synthesizes historical observations.
CREATE TABLE worker_schedules (
  name text PRIMARY KEY,
  last_slot timestamptz NOT NULL
);
CREATE TABLE worker_schedule_gaps (
  schedule_name text NOT NULL,
  first_slot timestamptz NOT NULL,
  last_slot timestamptz NOT NULL,
  missed_slots bigint NOT NULL CHECK (missed_slots > 0),
  PRIMARY KEY (schedule_name, first_slot)
);
INSERT INTO worker_schedules (name, last_slot)
SELECT 'workspace_check', max(schedule_slot) FROM job_queue
WHERE job_type = 'workspace_check' HAVING max(schedule_slot) IS NOT NULL;
