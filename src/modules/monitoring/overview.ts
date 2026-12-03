import { database } from '../../database/connection.ts';

type RuleStatus = 'OK' | 'PENDING' | 'FIRING' | null;
export interface Environment {
  id: string; slug: string; name: string; owner: string; last_telemetry_at: Date | null;
  health_status: RuleStatus; health_detail: string | null; health_checked: Date | null;
  silence_status: RuleStatus; silence_detail: string | null; silence_checked: Date | null;
}

export async function loadEnvironments() {
  return (await database().query<Environment>(`
    SELECT e.id, s.slug, e.name, t.name AS owner, e.last_telemetry_at,
      h.status AS health_status, h.last_detail AS health_detail, h.last_checked_at AS health_checked,
      c.status AS silence_status, c.last_detail AS silence_detail, c.last_checked_at AS silence_checked
    FROM environments e JOIN services s ON s.id = e.service_id JOIN teams t ON t.id = s.owner_team_id
    LEFT JOIN alert_rules hr ON hr.environment_id = e.id AND hr.rule_type = 'SERVICE_DOWN' AND hr.enabled
    LEFT JOIN rule_states h ON h.rule_id = hr.id AND e.healthcheck_url IS NOT NULL
    LEFT JOIN alert_rules cr ON cr.environment_id = e.id AND cr.rule_type = 'COLLECTOR_SILENT' AND cr.enabled
    LEFT JOIN rule_states c ON c.rule_id = cr.id
    ORDER BY s.slug, e.name`)).rows;
}

export function monitoringStatus(env: Environment): string {
  if (env.health_status === 'FIRING') return 'Service down';
  if (env.health_status === 'PENDING') return 'Pending warning';
  if (!env.last_telemetry_at) return 'Awaiting telemetry';
  if (env.silence_status === 'FIRING') return 'Collector silent';
  if (!env.health_status || !env.silence_status) return 'Awaiting checks';
  return 'Healthy';
}
