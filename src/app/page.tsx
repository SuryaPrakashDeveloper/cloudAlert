import { database } from '../database/connection';
import { requireAdmin } from '../modules/auth/session';
import { Brand } from './brand';
import { signOut } from './actions';

export const dynamic = 'force-dynamic';

type Environment = { id: string; slug: string; name: string; owner: string; last_telemetry_at: Date | null };
type Job = { id: string; job_type: string; status: string; run_at: Date; finished_at: Date | null; attempts: number };
const timestamp = (date: Date | null) => date ? date.toISOString().replace('T', ' ').slice(0, 19) : '—';

export default async function Overview() {
  await requireAdmin();
  const [environments, jobs] = await Promise.all([
    database().query<Environment>(`
      SELECT e.id, s.slug, e.name, t.name AS owner, e.last_telemetry_at
      FROM environments e JOIN services s ON s.id = e.service_id JOIN teams t ON t.id = s.owner_team_id
      ORDER BY s.slug, e.name`),
    database().query<Job>(`
      SELECT id, job_type, status, run_at, finished_at, attempts FROM job_queue ORDER BY id DESC LIMIT 8`)
  ]);
  return <>
    <header><div className="container topbar"><Brand/><form action={signOut}><button className="quiet">Sign out</button></form></div></header>
    <main className="container overview">
      <div className="title-row"><h1>Monitoring overview</h1><a className="quiet" href="/">Refresh</a></div>
      <section aria-labelledby="env-heading">
        <h2 id="env-heading">Service environments <small>{environments.rows.length}</small></h2>
        <div className="table-wrap"><table><thead><tr><th>Service</th><th>Environment</th><th>Owner</th><th>Last heartbeat (UTC)</th></tr></thead>
          <tbody>{environments.rows.map(env => <tr key={env.id}>
            <td className="identifier">{env.slug}</td><td>{env.name}</td><td>{env.owner}</td>
            <td>{env.last_telemetry_at ? timestamp(env.last_telemetry_at) : 'Awaiting telemetry'}</td>
          </tr>)}</tbody></table>
          {!environments.rowCount && <p className="empty">No environments registered. Run the database seed to add the demo environment.</p>}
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
