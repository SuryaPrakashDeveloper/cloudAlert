import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAdmin } from '../../../modules/auth/session';
import { incidentDetail } from '../../../modules/incidents/read';
import { LiveRefresh } from '../../live-refresh';
import { Brand } from '../../brand';
import { signOut } from '../../actions';

const utc = (time: Date) => time.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAdmin('/incidents/' + encodeURIComponent(id));
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) notFound();
  const data = await incidentDetail(id);
  if (!data) notFound();
  const { incident, history, deliveries } = data;
  return <>
    <LiveRefresh/>
    <header><div className="container topbar"><Brand/><form action={signOut}><button className="quiet">Sign out</button></form></div></header>
    <main className="container overview">
      <Link href="/">← Monitoring overview</Link>
      <div className="title-row incident-title"><h1>{incident.summary}</h1><span className={'status ' + incident.state.toLowerCase()}>{incident.state}</span></div>
      <p>{incident.service} / {incident.environment} · {incident.team}</p>
      <dl className="incident-meta">
        <div><dt>Opened</dt><dd>{utc(incident.opened_at)}</dd></div>
        <div><dt>Last observation</dt><dd>{utc(incident.last_seen_at)}</dd></div>
        {incident.resolved_at && <div><dt>Resolved</dt><dd>{utc(incident.resolved_at)}</dd></div>}
        <div><dt>Probable cause</dt><dd>{incident.root_cause_hint || 'Undetermined'}</dd></div>
      </dl>
      <section><h2>Incident timeline</h2><ol className="timeline">
        {history.map(event => <li key={event.id}><strong>{event.event_type}</strong> · {utc(event.created_at)}<p>{event.message}</p></li>)}
      </ol></section>
      <section><h2>Email notifications</h2>{deliveries.map(row => <article key={row.id} className="delivery-card">
        <div className="title-row"><strong>{row.event_type}</strong><span className={'status ' + row.status.toLowerCase()}>{row.status}</span></div>
        <p>{row.recipient_email} · {row.attempts} {row.attempts === 1 ? 'attempt' : 'attempts'}</p>
        <p>Queued {utc(row.created_at)}</p>
        {row.sent_at && <p>Accepted by provider {utc(row.sent_at)}</p>}
        {row.status === 'PENDING' && <p>Next attempt {utc(row.next_attempt_at)}</p>}
        {row.status === 'SENDING' && row.locked_until && <p>Claim expires {utc(row.locked_until)}</p>}
        {row.last_error && <p className="delivery-error">Last error: {row.last_error}</p>}
      </article>)}</section>
    </main>
  </>;
}
