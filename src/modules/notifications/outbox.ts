import { database, transaction } from '../../database/connection.ts';
import { DeliveryError, resend } from './provider.ts';
import type { EmailMessage, EmailProvider } from './provider.ts';

interface Claim extends EmailMessage { id: string; token: string; attempts: number }

export async function claimNotice(): Promise<Claim | undefined> {
  return transaction(async client => {
    await client.query(`
      UPDATE notification_outbox SET status='FAILED', claim_token=NULL, locked_until=NULL,
        last_error=concat_ws(' — ', 'Retry deadline expired', last_error)
      WHERE retry_deadline <= now() AND (status='PENDING' OR (status='SENDING' AND locked_until <= now()))`);
    const { rows } = await client.query<Claim>(`
      WITH due AS (
        SELECT o.id FROM notification_outbox o
        WHERE (o.status='PENDING' OR (o.status='SENDING' AND o.locked_until <= now()))
          AND o.next_attempt_at <= now() AND now() < o.retry_deadline
          AND (o.event_type='OPENING' OR NOT EXISTS (
            SELECT 1 FROM notification_outbox opening WHERE opening.incident_id=o.incident_id
              AND opening.event_type='OPENING' AND opening.status IN ('PENDING','SENDING')))
        ORDER BY o.next_attempt_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
      )
      UPDATE notification_outbox o SET status='SENDING', attempts=o.attempts+1,
        sender_email=coalesce(o.sender_email,$1), claim_token=gen_random_uuid(), locked_until=now()+interval '60 seconds'
      FROM due WHERE o.id=due.id RETURNING o.id, o.attempts, o.claim_token AS token,
        o.notification_key AS key, o.sender_email AS "from", o.recipient_email AS "to",
        o.subject, o.body_html AS html, o.body_text AS text`, [process.env.RESEND_FROM_EMAIL?.trim() || null]);
    return rows[0];
  });
}

export async function processOutbox(provider: EmailProvider = resend) {
  const claim = await claimNotice();
  if (!claim) return;
  const { id, token, attempts, ...message } = claim;
  let providerId: string;
  try {
    providerId = await provider.send(message);
  } catch (error) {
    const failure = error instanceof DeliveryError ? error : new DeliveryError('Email transport failed; delivery unconfirmed.', true);
    const seconds = Math.max(Math.min(3600, 5 * 2 ** Math.min(attempts - 1, 10)), Math.min(failure.retryAfterSeconds, 86400));
    await database().query(`
      UPDATE notification_outbox SET claim_token=NULL, locked_until=NULL, last_error=$3,
        status=CASE WHEN $4 AND now()+make_interval(secs=>$5) < retry_deadline THEN 'PENDING' ELSE 'FAILED' END,
        next_attempt_at=least(now()+make_interval(secs=>$5), retry_deadline)
      WHERE id=$1 AND claim_token=$2 AND status='SENDING' AND locked_until > now()`,
      [id, token, failure.message.slice(0, 500), failure.retryable, seconds]);
    return;
  }
  // A DB error here leaves the lease recoverable using the same provider key.
  await database().query(`
    UPDATE notification_outbox SET status='SENT', sent_at=now(), provider_message_id=$3,
      claim_token=NULL,locked_until=NULL,last_error=NULL
    WHERE id=$1 AND claim_token=$2 AND status='SENDING' AND locked_until > now()`, [id, token, providerId]);
}
