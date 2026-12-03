import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { database, endDatabase, transaction } from '../src/database/connection.ts';
import { POST } from '../src/app/api/ingest/heartbeat/route.ts';
import { loadEnvironments, monitoringStatus } from '../src/modules/monitoring/overview.ts';
import { checkHealth, checkSilence } from '../src/worker/monitoring.ts';
import { scheduleWorkspaceCheck } from '../src/modules/jobs/queue.ts';
import { runSlot } from '../src/worker/schedule.ts';
import { runScript, withTestDatabase } from './test-database.ts';

test('upgrade a seeded Step 1 database without changing its migration history', async () => {
  await withTestDatabase(async () => {
    const sql = await readFile(new URL('../src/database/migrations/001_initial_schema.sql', import.meta.url), 'utf8');
    const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
    await database().query(sql);
    await database().query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now())');
    await database().query("INSERT INTO schema_migrations(name,checksum) VALUES ('001_initial_schema.sql',$1)", [checksum]);
    await runScript('src/database/seed.ts');
    await database().query("UPDATE alert_rules SET sustained_seconds = 120 WHERE rule_type = 'COLLECTOR_SILENT'");
    await runScript('src/database/migrate.ts');
    await runScript('src/database/migrate.ts');
    assert.equal((await database().query("SELECT sustained_seconds FROM alert_rules WHERE rule_type = 'COLLECTOR_SILENT'")).rows[0].sustained_seconds, 0);
    assert.equal((await database().query("SELECT checksum FROM schema_migrations WHERE name LIKE '001%'")).rows[0].checksum, checksum);
    await database().query("UPDATE schema_migrations SET checksum = 'bad' WHERE name LIKE '001%'");
    await assert.rejects(runScript('src/database/migrate.ts'), /Applied migration changed/);
  }, false);
});

test('scheduled slots are unique across workers and missed checks remain visible', async () => {
  await withTestDatabase(async () => {
    await Promise.all([scheduleWorkspaceCheck(), scheduleWorkspaceCheck()]);
    await scheduleWorkspaceCheck();
    const slots = await database().query(`
      SELECT count(*) AS jobs, count(DISTINCT schedule_slot) AS slots,
        pg_sequence_last_value(pg_get_serial_sequence('job_queue','id')::regclass) AS allocated
      FROM job_queue WHERE job_type = 'workspace_check'`);
    assert.ok(Number(slots.rows[0].jobs) >= 1);
    assert.equal(slots.rows[0].jobs, slots.rows[0].slots);
    assert.equal(slots.rows[0].jobs, slots.rows[0].allocated);
    let checks = 0;
    const observe = async () => { checks++; };
    await runSlot('health_check', 10, observe);
    await database().query("UPDATE worker_schedules SET last_slot = last_slot - interval '40 seconds' WHERE name = 'health_check'");
    await runSlot('health_check', 10, observe);
    assert.equal(checks, 2);
    const gap = await database().query("SELECT missed_slots::int FROM worker_schedule_gaps WHERE schedule_name = 'health_check'");
    assert.ok(gap.rows[0].missed_slots >= 3);
  });
});

test('heartbeat authorization, silence and live health transitions', async t => {
  await withTestDatabase(async () => {
    const key = randomBytes(32).toString('hex');
    const oldKey = process.env.DEMO_INGEST_KEY;
    process.env.DEMO_INGEST_KEY = key;
    try { await runScript('src/database/seed.ts'); }
    finally {
      if (oldKey === undefined) delete process.env.DEMO_INGEST_KEY;
      else process.env.DEMO_INGEST_KEY = oldKey;
    }
    let healthy = true;
    const server = createServer((_req, res) => res.writeHead(healthy ? 200 : 503).end());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const env = (await loadEnvironments())[0].id;
      await database().query('UPDATE environments SET healthcheck_url = $1 WHERE id = $2', ['http://127.0.0.1:' + address.port + '/health', env]);
      const status = async () => monitoringStatus((await loadEnvironments()).find(e => e.id === env)!);
      const heartbeat = (token?: string) => POST(new Request('http://localhost/api/ingest/heartbeat', {
        method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}
      }));
      const health = () => transaction(checkHealth);
      const silence = () => transaction(checkSilence);
      await t.test('await the first heartbeat even after a successful probe', async () => {
        await health(); await silence();
        assert.equal(await status(), 'Awaiting telemetry');
      });
      await t.test('reject missing, invalid and revoked keys; update only the authenticated environment', async () => {
        await database().query("INSERT INTO environments (service_id,name) SELECT service_id,'other' FROM environments WHERE id = $1", [env]);
        assert.equal((await heartbeat()).status, 401);
        assert.equal((await heartbeat('incorrect')).status, 401);
        await database().query('UPDATE ingest_keys SET revoked_at = now() WHERE environment_id = $1', [env]);
        assert.equal((await heartbeat(key)).status, 401);
        assert.equal((await database().query('SELECT id FROM environments WHERE last_telemetry_at IS NOT NULL')).rowCount, 0);
        await database().query('UPDATE ingest_keys SET revoked_at = NULL WHERE environment_id = $1', [env]);
        assert.equal((await heartbeat(key)).status, 200);
        assert.deepEqual((await database().query('SELECT id FROM environments WHERE last_telemetry_at IS NOT NULL')).rows, [{ id: env }]);
      });
      await t.test('use the environment timeout once while the HTTP endpoint is healthy', async () => {
        await database().query("UPDATE environments SET heartbeat_timeout_seconds = 45, last_telemetry_at = now() - interval '44 seconds' WHERE id = $1", [env]);
        await silence(); assert.equal(await status(), 'Healthy');
        await database().query("UPDATE environments SET last_telemetry_at = now() - interval '46 seconds' WHERE id = $1", [env]);
        await silence(); assert.equal(await status(), 'Collector silent');
        await heartbeat(key); assert.equal(await status(), 'Healthy');
      });
      await t.test('a short probe failure clears on the next successful probe', async () => {
        healthy = false; await health(); assert.equal(await status(), 'Pending warning');
        healthy = true; await health(); assert.equal(await status(), 'Healthy');
        assert.equal((await database().query("SELECT pending_since FROM rule_states WHERE last_detail LIKE 'Health probe%'")).rows[0].pending_since, null);
      });
      await t.test('a fresh worker preserves pending_since and requires a new failed observation to fire', async () => {
        healthy = false; await health();
        await database().query("UPDATE rule_states SET pending_since = now() - interval '31 seconds' WHERE status = 'PENDING'");
        const pending = async () => (await database().query('SELECT pending_since FROM rule_states WHERE pending_since IS NOT NULL')).rows[0].pending_since;
        const since = await pending();
        await endDatabase();
        await silence(); assert.equal(await status(), 'Pending warning');
        await runScript('src/worker/index.ts', '--once');
        assert.equal(await status(), 'Service down');
        assert.deepEqual(await pending(), since);
        healthy = true; await health(); assert.equal(await status(), 'Healthy');
        assert.equal((await database().query('SELECT id FROM incidents UNION ALL SELECT id FROM notification_outbox')).rowCount, 0);
      });
    } finally {
      const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed;
    }
  });
});
