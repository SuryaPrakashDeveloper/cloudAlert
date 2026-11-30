# CloudAlert

The first milestone registers `checkout-api / staging` in an admin-only dashboard. An independent worker schedules one database check per minute, counts the registered environments, and records its completion. The dashboard shows actual queue results and the most recent heartbeat when one exists.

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

Start the app and worker in separate terminals.

```powershell
pnpm dev
```

```powershell
pnpm worker
```

Open [the local dashboard](http://127.0.0.1:3000). After signing in, refresh to see the latest worker jobs. `Awaiting telemetry` is expected until the demo service and heartbeat ingestion are added in Step 2.

## Verification

```powershell
pnpm worker:once
pnpm test:queue
pnpm typecheck
pnpm build
```

`worker:once` runs one scheduling and polling cycle. Multiple runs in the same minute share a schedule slot. The queue test uses a temporary schema in the configured database to exercise concurrent claims, lease expiry, stale completions, and retry limits.
