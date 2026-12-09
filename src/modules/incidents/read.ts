import { database } from '../../database/connection.ts';

interface Incident {
  id: string; summary: string; state: 'FIRING' | 'RESOLVED'; service: string; environment: string;
  team: string; root_cause_hint: string | null; opened_at: Date; last_seen_at: Date; resolved_at: Date | null;
}
const selectIncident = `SELECT i.*, s.slug AS service, e.name AS environment, t.name AS team
  FROM incidents i JOIN environments e ON i.environment_id=e.id
  JOIN services s ON s.id=e.service_id JOIN teams t ON t.id=s.owner_team_id`;

export async function incidentOverview() {
  const [active, recent, failures] = await Promise.all([
    database().query<Incident>(selectIncident + " WHERE i.state='FIRING' ORDER BY i.opened_at DESC"),
    database().query<Incident>(selectIncident + " WHERE i.state='RESOLVED' ORDER BY i.resolved_at DESC LIMIT 10"),
    database().query<{ incident_id: string; count: number }>(`
      SELECT incident_id,(count(*) OVER ())::int AS count FROM notification_outbox
      WHERE status='FAILED' ORDER BY created_at DESC,id DESC LIMIT 1`)
  ]);
  return { active: active.rows, recent: recent.rows, failure: failures.rows[0] };
}

interface History { id: string; event_type: string; message: string; created_at: Date }
interface Delivery {
  id: string; event_type: string; status: string; attempts: number; recipient_email: string;
  created_at: Date; next_attempt_at: Date; locked_until: Date | null; sent_at: Date | null; last_error: string | null;
}
export async function incidentDetail(id: string) {
  const { rows: [incident] } = await database().query<Incident>(selectIncident + ' WHERE i.id=$1', [id]);
  if (!incident) return null;
  const [history, deliveries] = await Promise.all([
    database().query<History>('SELECT id,event_type,message,created_at FROM incident_events WHERE incident_id=$1 ORDER BY created_at,id', [id]),
    database().query<Delivery>(`SELECT id,event_type,status,attempts,recipient_email,created_at,next_attempt_at,
      locked_until,sent_at,last_error FROM notification_outbox WHERE incident_id=$1 ORDER BY created_at,event_type`, [id])
  ]);
  return { incident, history: history.rows, deliveries: deliveries.rows };
}
