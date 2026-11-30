import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
import { database } from '../src/database/connection.ts';
import { claimDueJob, complete, retry, scheduleWorkspaceCheck } from '../src/modules/jobs/queue.ts';

test('the queue survives competing workers, stale leases and exhausted retries', async () => {
  const base = process.env.DATABASE_URL;
  assert.ok(base, 'DATABASE_URL is required');
  const admin = new pg.Client({ connectionString: base });
  const schema = 'cloudalert_test_' + randomUUID().replaceAll('-', '');
  await admin.connect();
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const uri = new URL(base);
    uri.searchParams.set('options', '-csearch_path=' + schema);
    process.env.DATABASE_URL = uri.toString();
    const pool = database();
    await pool.query(await readFile(new URL('../src/database/migrations/001_initial_schema.sql', import.meta.url), 'utf8'));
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
  } finally {
    await database().end();
    process.env.DATABASE_URL = base;
    // The generated schema belongs only to this test invocation.
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});
