import type { PoolClient } from 'pg';
import { queueNotice } from '../notifications/email.ts';

type Observation = {
  rule_id: string; rule_type: 'SERVICE_DOWN' | 'COLLECTOR_SILENT'; environment_id: string;
  environment: string; service: string; team: string; recipient: string | null;
  status: string; detail: string; health: string | null;
};

// Call within the observation's transaction, holding its environment row lock.
export async function syncIncident(client: PoolClient, ruleId: string) {
  const { rows: [rule] } = await client.query<Observation>(`
    SELECT r.id AS rule_id, r.rule_type, e.id AS environment_id, e.name AS environment,
      s.slug AS service, t.name AS team, t.alert_email AS recipient, rs.status, rs.last_detail AS detail,
      hs.status AS health FROM alert_rules r JOIN rule_states rs ON rs.rule_id=r.id
      JOIN environments e ON e.id=r.environment_id JOIN services s ON s.id=e.service_id
      JOIN teams t ON t.id=s.owner_team_id
      LEFT JOIN alert_rules hr ON hr.environment_id=e.id AND hr.rule_type='SERVICE_DOWN'
        AND hr.enabled AND e.healthcheck_url IS NOT NULL
      LEFT JOIN rule_states hs ON hs.rule_id=hr.id WHERE r.id=$1`, [ruleId]);
  if (!rule || rule.status === 'PENDING') return;
  const fingerprint = rule.rule_type.toLowerCase() + ':' + rule.environment_id;
  const { rows: [active] } = await client.query<{ id: string; summary: string; root_cause_hint: string }>(
    "SELECT id, summary, root_cause_hint FROM incidents WHERE fingerprint=$1 AND state='FIRING' FOR UPDATE", [fingerprint]);
  const opening = rule.status === 'FIRING';
  if (opening && active) {
    await client.query('UPDATE incidents SET last_seen_at=clock_timestamp() WHERE id=$1', [active.id]);
    return;
  }
  const outage = rule.rule_type === 'SERVICE_DOWN';
  if (opening && !outage && rule.health !== 'OK') return;
  if (!opening && !active) return;
  const summary = active?.summary ?? (outage ? 'Service down' : 'Collector silent');
  const cause = active?.root_cause_hint ?? (outage ? 'The configured health endpoint is failing its probe.'
    : 'The service passed its health probe, but its collector stopped reporting.');
  const { rows: [transition] } = opening ? await client.query<{ id: string; at: Date }>(`
    INSERT INTO incidents (environment_id,rule_id,fingerprint,state,summary,root_cause_hint,opened_at,last_seen_at)
    VALUES ($1,$2,$3,'FIRING',$4,$5,statement_timestamp(),statement_timestamp())
    RETURNING id, opened_at AS at`, [rule.environment_id, ruleId, fingerprint, summary, cause])
    : await client.query<{ id: string; at: Date }>(`
      UPDATE incidents SET state='RESOLVED', resolved_at=statement_timestamp(),last_seen_at=statement_timestamp()
      WHERE id=$1 RETURNING id,resolved_at AS at`, [active.id]);
  await client.query(`
    INSERT INTO incident_events (incident_id,event_type,message,created_at) VALUES ($1,$2,$3,$4)`,
    [transition.id, opening ? 'OPENED' : 'RESOLVED', rule.detail, transition.at]);
  await queueNotice(client, { incidentId: transition.id, at: transition.at, service: rule.service,
    environment: rule.environment, team: rule.team, recipient: rule.recipient, summary, cause,
    detail: rule.detail, event: opening ? 'OPENING' : 'RECOVERY' });
}
