import { database } from '../database/connection';
import { requireAdmin } from '../modules/auth/session';
import { Brand } from './brand';
import { signOut } from './actions';
import { loadEnvironments, monitoringStatus } from '../modules/monitoring/overview';
import { LiveRefresh } from './live-refresh';
import { incidentOverview } from '../modules/incidents/read';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

type Job = { id: string; job_type: string; status: string; run_at: Date; finished_at: Date | null; attempts: number };
const timestamp = (date: Date | null) => date ? date.toISOString().replace('T', ' ').slice(0, 19) : '—';

export default async function Overview() {
  await requireAdmin();
  const [environments, incidents, jobs] = await Promise.all([
    loadEnvironments(),
    incidentOverview(),
    database().query<Job>(`
      SELECT id, job_type, status, run_at, finished_at, attempts FROM job_queue ORDER BY id DESC LIMIT 8`)
  ]);
  return <>
    <LiveRefresh/>
    <header><div className="container topbar"><Brand/><form action={signOut}><button className="quiet">Sign out</button></form></div></header>
    <main className="container overview">
      <div className="title-row"><h1>Monitoring overview</h1><a className="quiet" href="/">Refresh</a></div>
      {incidents.failure && <aside className="delivery-warning" role="alert">
        <strong>Failed email deliveries ({incidents.failure.count})</strong>
        <Link href={'/incidents/' + incidents.failure.incident_id}>View latest failure</Link>
      </aside>}
      <section aria-labelledby="incidents-heading">
        <h2 id="incidents-heading">Incidents <small>{incidents.active.length} active</small></h2>
        <div className="table-wrap"><table><thead><tr><th>Incident</th><th>Service / environment</th><th>State</th><th>Opened (UTC)</th></tr></thead>
          <tbody>{[...incidents.active,...incidents.recent].map(i => <tr key={i.id}>
            <td><Link href={'/incidents/' + i.id}>{i.summary}</Link></td><td>{i.service} / {i.environment}</td>
            <td><span className={'status ' + i.state.toLowerCase()}>{i.state}</span></td><td>{timestamp(i.opened_at)}</td>
          </tr>)}</tbody></table>
          {!incidents.active.length && !incidents.recent.length && <p className="empty">No incidents recorded.</p>}
        </div>
      </section>
      <section aria-labelledby="env-heading">
        <h2 id="env-heading">Service environments <small>{environments.length}</small></h2>
        <div className="table-wrap"><table><thead><tr><th>Service / environment</th><th>Status</th><th>Health check (UTC)</th><th>Collector check (UTC)</th><th>Last heartbeat (UTC)</th></tr></thead>
          <tbody>{environments.map(env => {
            const status = monitoringStatus(env);
            return <tr key={env.id}>
              <td><span className="identifier">{env.slug} / {env.name}</span><span className="detail">{env.owner}</span></td>
              <td><span className={'status ' + status.toLowerCase().replaceAll(' ', '-')}>{status}</span></td>
              <td>{timestamp(env.health_checked)}<span className="detail">{env.health_detail}</span></td>
              <td>{timestamp(env.silence_checked)}<span className="detail">{env.silence_detail}</span></td>
              <td>{env.last_telemetry_at ? timestamp(env.last_telemetry_at) : 'Awaiting telemetry'}</td>
            </tr>;
          })}</tbody></table>
          {!environments.length && <p className="empty">No environments registered. Run the database seed to add the demo environment.</p>}
        </div>
      </section>
      <section aria-labelledby="jobs-heading">
        <h2 id="jobs-heading">Recent worker jobs</h2>
        <div className="table-wrap"><table><thead><tr><th>Job</th><th>Status</th><th>Attempts</th><th>Scheduled (UTC)</th><th>Finished (UTC)</th></tr></thead>
        <tbody>{jobs.rows.map(job => <tr key={job.id}>
          <td><span className="identifier">{job.job_type === 'workspace_check' ? 'Workspace check' : job.job_type}</span> <span className="muted">#{job.id}</span></td>
          <td><span className={'status ' + job.status.toLowerCase()}>{job.status.toLowerCase()}</span></td>
          <td>{job.attempts}</td><td>{timestamp(job.run_at)}</td><td>{timestamp(job.finished_at)}</td>
        </tr>)}</tbody></table>
        {!jobs.rowCount && <p className="empty">Waiting for the worker to schedule its first check.</p>}</div>
      </section>
    </main>
  </>;
}
