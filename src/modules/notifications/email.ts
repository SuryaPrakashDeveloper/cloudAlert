import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

export interface IncidentNotice {
  incidentId: string; service: string; environment: string; team: string;
  recipient: string | null; summary: string; cause: string; at: Date;
  event: 'OPENING' | 'RECOVERY'; detail: string;
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export async function queueNotice(client: PoolClient, notice: IncidentNotice) {
  if (!notice.recipient?.trim()) throw new Error('Missing alert_email for team ' + notice.team + '. Configure an alert recipient before queueing email.');
  const sender = process.env.RESEND_FROM_EMAIL?.trim();
  if (!sender) throw new Error('Set RESEND_FROM_EMAIL before queueing incident email.');
  const base = process.env.APP_BASE_URL?.trim();
  if (!base || !/^https?:\/\//i.test(base)) throw new Error('Set APP_BASE_URL to the dashboard HTTP(S) URL.');
  const link = new URL('/incidents/' + notice.incidentId, base);
  if (link.username || link.password) throw new Error('APP_BASE_URL must be a dashboard URL without credentials.');
  const id = randomUUID();
  const state = notice.event === 'OPENING' ? 'FIRING' : 'RESOLVED';
  const subject = '[' + state + '] ' + notice.service + ' / ' + notice.environment + ' — ' + notice.summary;
  const fields = [
    ['Service', notice.service], ['Environment', notice.environment], ['Owner', notice.team],
    ['Notification ID', id], ['Time (UTC)', notice.at.toISOString()],
    ['Probable cause', notice.cause], ['Observation', notice.detail]
  ];
  const text = [subject, ...fields.map(([label, value]) => label + ': ' + value), 'Incident: ' + link.href].join('\n');
  const html = '<h1>' + escapeHtml(subject) + '</h1><dl>' + fields.map(([label, value]) =>
    '<dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd>').join('') +
    '</dl><a href="' + escapeHtml(link.href) + '">View incident</a>';
  await client.query(`
    INSERT INTO notification_outbox (id, incident_id, event_type, notification_key, recipient_email,
      sender_email, subject, body_html, body_text)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, notice.incidentId, notice.event,
    notice.incidentId + ':' + notice.event, notice.recipient, sender, subject, html, text]);
}
