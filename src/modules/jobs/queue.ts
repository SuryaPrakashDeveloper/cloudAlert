import { database, transaction } from '../../database/connection.ts';
import { runSlot } from '../../worker/schedule.ts';

export interface ClaimedJob {
  id: string;
  job_type: string;
  claim_token: string;
}

export async function scheduleWorkspaceCheck() {
  await runSlot('workspace_check', 60, async (client, slot) => {
    await client.query(`
      INSERT INTO job_queue (job_type, schedule_slot, run_at)
      SELECT 'workspace_check', $1, $1 WHERE NOT EXISTS (
        SELECT 1 FROM job_queue WHERE job_type = 'workspace_check' AND schedule_slot = $1)
      ON CONFLICT (job_type, schedule_slot) DO NOTHING`, [slot]);
  });
}

export async function claimDueJob(): Promise<ClaimedJob | undefined> {
  return transaction(async client => {
    await client.query(`
      UPDATE job_queue SET status = 'FAILED', claim_token = NULL, locked_until = NULL,
        finished_at = now(), last_error = 'Final claim expired'
      WHERE status = 'PROCESSING' AND locked_until <= now() AND attempts >= max_attempts`);
    const { rows } = await client.query<ClaimedJob>(`
      WITH candidate AS (
        SELECT id FROM job_queue WHERE run_at <= now() AND attempts < max_attempts
          AND (status = 'PENDING' OR (status = 'PROCESSING' AND locked_until <= now()))
        ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE job_queue j SET status = 'PROCESSING', claim_token = gen_random_uuid(),
        locked_until = now() + interval '60 seconds', attempts = attempts + 1
      FROM candidate WHERE j.id = candidate.id
      RETURNING j.id, j.job_type, j.claim_token`);
    return rows[0];
  });
}

export async function perform(job: ClaimedJob) {
  if (job.job_type !== 'workspace_check') throw new Error('Unsupported job type: ' + job.job_type);
  const { rows } = await database().query(`
    SELECT count(*)::int AS environments FROM environments`);
  return { environments: rows[0].environments };
}

export async function complete(job: ClaimedJob, result: Record<string, unknown>) {
  const saved = await database().query(`
    UPDATE job_queue SET status = 'COMPLETED', claim_token = NULL, locked_until = NULL,
      result = $3, finished_at = now(), last_error = NULL
    WHERE id = $1 AND claim_token = $2 AND status = 'PROCESSING' AND locked_until > now()`,
    [job.id, job.claim_token, result]);
  return saved.rowCount === 1;
}

export async function retry(job: ClaimedJob, message: string) {
  await database().query(`
    UPDATE job_queue SET
      status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
      finished_at = CASE WHEN attempts >= max_attempts THEN now() END,
      run_at = now() + (interval '1 second' * power(2, least(attempts, 8))),
      claim_token = NULL, locked_until = NULL, last_error = $3
    WHERE id = $1 AND claim_token = $2 AND status = 'PROCESSING' AND locked_until > now()`,
    [job.id, job.claim_token, message.slice(0, 1000)]);
}
