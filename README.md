# CloudAlert

CloudAlert monitors `checkout-api / staging` with a live HTTP probe and an authenticated collector heartbeat. The admin dashboard refreshes every ten seconds and shows the two check times, probe details, last heartbeat, and recent workspace jobs.

## Windows setup

Use Node.js 24 or newer, pnpm, and native PostgreSQL (tested with PostgreSQL 18).

```powershell
pnpm install
pnpm local:setup
pnpm db:migrate
pnpm db:seed
```

`local:setup` creates a private cluster in `.local/pgdata` listening on `127.0.0.1:55432`. It generates a database account, an admin password, a signing secret, and a demo ingestion key. The admin password is the `ADMIN_PASSWORD` value in the ignored `.env.local` file. Run `local:start` on subsequent days and `local:stop` to shut down this project's database. For a nonstandard PostgreSQL installation, set `PG_BIN` to its bin directory.

To use a database you already provisioned, fill in `.env.local` from `.env.example` and run the migration and seed commands. Use a random secret and ingestion key of at least 32 characters and an admin password of at least 16 characters.

## Run the milestone

Start the app, worker, and demo service in three separate terminals.

```powershell
pnpm dev
```

```powershell
pnpm worker
```

```powershell
pnpm demo
```

Open [the local dashboard](http://127.0.0.1:3000) and sign in. The demo serves [its health endpoint](http://127.0.0.1:4001/health) and sends its first heartbeat at startup, then every 15 seconds. Before its first heartbeat the collector shows **Awaiting telemetry**. The worker checks health and silence independently every ten seconds. Workspace jobs have a separate one-minute schedule.

### Exercise the demo

1. For a silent collector, run `Invoke-RestMethod -Method Post http://127.0.0.1:4001/_demo/heartbeat/pause`. The health endpoint continues returning 200. The first silence evaluation strictly past the configured timeout (120 seconds by default) shows **Collector silent**. Use the same command with `/resume` to send a fresh heartbeat.
2. For a short outage, stop the demo with Ctrl+C. Once the dashboard shows **Pending warning**, restart it with `pnpm demo` within 30 seconds of the first observed failure. The next successful probe clears the warning.
3. For a sustained outage, stop the demo and leave it stopped. The first live failed probe at least 30 seconds after the initial failed observation shows **Service down**. Restarting the worker preserves the original failure time. Restart the demo to restore **Healthy**.

Each schedule stores its last completed slot in `worker_schedules`. The worker records missed slots after downtime in `worker_schedule_gaps` and resumes with a live observation. Probe and heartbeat evaluations are stored in `rule_states`.

## Verification

```powershell
pnpm worker:once
pnpm test
pnpm typecheck
pnpm build
```

`worker:once` handles the currently due checks and one queue poll. The tests use isolated schemas in the configured database and a temporary local HTTP endpoint.
