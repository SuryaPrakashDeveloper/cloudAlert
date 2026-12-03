import assert from 'node:assert/strict';
import test from 'node:test';
import { withTestDatabase } from './test-database.ts';
import { database } from '../src/database/connection.ts';
import { claimDueJob, complete, retry, scheduleWorkspaceCheck } from '../src/modules/jobs/queue.ts';

test('the queue survives competing workers, stale leases and exhausted retries', async () => {
  await withTestDatabase(async () => {
    const pool = database();
    await scheduleWorkspaceCheck();
    const claims = (await Promise.all([claimDueJob(), claimDueJob()])).filter(job => job !== undefined);
    assert.equal(claims.length, 1);
    const original = claims[0];
    await pool.query("UPDATE job_queue SET locked_until = now() - interval '1 second' WHERE id = $1", [original.id]);
    const reclaimed = await claimDueJob();
    assert.ok(reclaimed);
    assert.equal(reclaimed.id, original.id);
    assert.notEqual(reclaimed.claim_token, original.claim_token);
    assert.equal(await complete(original, {}), false);
    await retry(original, 'stale result');
    assert.equal(await complete(reclaimed, { environments: 1 }), true);

    await pool.query("INSERT INTO job_queue (job_type, max_attempts) VALUES ('last_attempt', 1)");
    const final = await claimDueJob();
    assert.ok(final);
    await pool.query("UPDATE job_queue SET locked_until = now() - interval '1 second' WHERE id = $1", [final.id]);
    assert.equal(await claimDueJob(), undefined);
    const finalState = await pool.query('SELECT status, attempts FROM job_queue WHERE id = $1', [final.id]);
    assert.deepEqual(finalState.rows[0], { status: 'FAILED', attempts: 1 });
  });
});
