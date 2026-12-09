import type { PoolClient } from 'pg';
import { syncIncident } from '../modules/incidents/lifecycle.ts';

type Target = { id: string; environment_id: string; healthcheck_url: string; sustained_seconds: number };

async function probe(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual', cache: 'no-store' });
    await response.body?.cancel();
    return { healthy: response.ok, detail: 'Health probe returned HTTP ' + response.status };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return { healthy: false, detail: timedOut ? 'Health probe timed out' : 'Health endpoint unreachable' };
  }
}

async function saveProbe(client: PoolClient, target: Target, result: Awaited<ReturnType<typeof probe>>) {
  await client.query('SELECT id FROM environments WHERE id=$1 FOR UPDATE', [target.environment_id]);
  // Use the time of the live result. Only an actual failed probe can fire
  // a pending outage, including the first observation after a worker restart.
  await client.query(`
    INSERT INTO rule_states (rule_id, status, pending_since, last_checked_at, last_detail)
    VALUES ($1, CASE WHEN $2 THEN 'OK' WHEN $3::int = 0 THEN 'FIRING' ELSE 'PENDING' END,
      CASE WHEN $2 THEN NULL ELSE statement_timestamp() END, statement_timestamp(), $4)
    ON CONFLICT (rule_id) DO UPDATE SET
      status = CASE WHEN $2 THEN 'OK'
        WHEN rule_states.status = 'FIRING' OR $3::int = 0 OR
          EXCLUDED.last_checked_at - rule_states.pending_since >= make_interval(secs => $3::int)
          THEN 'FIRING' ELSE 'PENDING' END,
      pending_since = CASE WHEN $2 THEN NULL ELSE COALESCE(rule_states.pending_since, EXCLUDED.pending_since) END,
      last_checked_at = EXCLUDED.last_checked_at, last_detail = EXCLUDED.last_detail,
      updated_at = EXCLUDED.last_checked_at`, [target.id, result.healthy, target.sustained_seconds, result.detail]);
  await syncIncident(client, target.id);
}

export async function checkHealth(client: PoolClient) {
  const { rows } = await client.query<Target>(`
    SELECT r.id, r.environment_id, r.sustained_seconds, e.healthcheck_url FROM alert_rules r
    JOIN environments e ON e.id = r.environment_id
    WHERE r.enabled AND r.rule_type = 'SERVICE_DOWN' AND e.healthcheck_url IS NOT NULL ORDER BY e.id`);
  // Bound concurrent HTTP requests even when many environments are configured.
  for (let start = 0; start < rows.length; start += 8) {
    const batch = rows.slice(start, start + 8);
    const results = await Promise.all(batch.map(target => probe(target.healthcheck_url)));
    for (const [i, target] of batch.entries()) await saveProbe(client, target, results[i]);
  }
}

export async function checkSilence(client: PoolClient) {
  // Serialize evaluation with heartbeat ingestion on the environment row.
  // A heartbeat arriving during a check either participates or clears it next.
  const states = await client.query<{ rule_id: string }>(`
    WITH signals AS MATERIALIZED (
      SELECT r.id, e.last_telemetry_at, e.heartbeat_timeout_seconds FROM environments e
      JOIN alert_rules r ON r.environment_id = e.id
      WHERE r.enabled AND r.rule_type = 'COLLECTOR_SILENT' ORDER BY e.id FOR UPDATE OF e
    ), evaluated AS (
      SELECT *, statement_timestamp() - last_telemetry_at > make_interval(secs => heartbeat_timeout_seconds)
        AS silent FROM signals
    )
    INSERT INTO rule_states (rule_id, status, last_checked_at, last_detail, updated_at)
    SELECT id, CASE WHEN silent THEN 'FIRING' ELSE 'OK' END, statement_timestamp(),
      CASE WHEN last_telemetry_at IS NULL THEN 'Awaiting telemetry'
           WHEN silent THEN 'Heartbeat exceeded the ' || heartbeat_timeout_seconds || 's timeout'
           ELSE 'Heartbeat received within timeout' END, statement_timestamp() FROM evaluated
    ON CONFLICT (rule_id) DO UPDATE SET status = EXCLUDED.status, pending_since = NULL,
      last_checked_at = EXCLUDED.last_checked_at, last_detail = EXCLUDED.last_detail, updated_at = EXCLUDED.updated_at
    RETURNING rule_id`);
  for (const row of states.rows) await syncIncident(client, row.rule_id);
}
