ALTER TABLE notification_outbox
  ADD COLUMN sender_email text,
  ADD COLUMN provider_message_id text,
  ADD CONSTRAINT outbox_sending_claim CHECK (
    (status = 'SENDING') = (claim_token IS NOT NULL AND locked_until IS NOT NULL)
    AND (claim_token IS NULL) = (locked_until IS NULL)
  );
CREATE INDEX outbox_due ON notification_outbox (next_attempt_at, id)
  WHERE status IN ('PENDING', 'SENDING');
CREATE INDEX incidents_state_opened ON incidents (state, opened_at DESC);
CREATE INDEX incident_history ON incident_events (incident_id, created_at, id);
