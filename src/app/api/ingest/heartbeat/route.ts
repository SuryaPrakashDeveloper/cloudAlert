import { createHash } from 'node:crypto';
import { transaction } from '../../../../database/connection.ts';
import { syncIncident } from '../../../../modules/incidents/lifecycle.ts';

export async function POST(request: Request): Promise<Response> {
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '');
  if (match && match[1].length <= 4096) {
    const hash = createHash('sha256').update(match[1]).digest('hex');
    const accepted = await transaction(async client => {
      const env = await client.query(`
        UPDATE environments e SET last_telemetry_at = GREATEST(e.last_telemetry_at, now())
        FROM ingest_keys k WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND e.id = k.environment_id
        RETURNING e.id`, [hash]);
      if (!env.rowCount) return false;
      const recovered = await client.query<{ rule_id: string }>(`
        UPDATE rule_states s SET status = 'OK', pending_since = NULL,
          last_detail = 'Heartbeat received', updated_at = clock_timestamp()
        FROM alert_rules r WHERE s.rule_id = r.id AND r.environment_id = $1
          AND r.rule_type = 'COLLECTOR_SILENT' AND s.status = 'FIRING' RETURNING s.rule_id`, [env.rows[0].id]);
      for (const row of recovered.rows) await syncIncident(client, row.rule_id);
      return true;
    });
    if (accepted) return Response.json({ accepted: true });
  }
  return Response.json({ error: 'Invalid collector credential' }, {
    status: 401, headers: { 'WWW-Authenticate': 'Bearer' }
  });
}
