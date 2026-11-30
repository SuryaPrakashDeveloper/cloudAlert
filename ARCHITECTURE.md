# CloudAlert — Architecture & Product Blueprint (Review Document v3)

> **Status:** Locked Architecture for Implementation (No application code written yet)  
> **Stack Focus:** Minimal Custom Backend (`Next.js + TypeScript + pg + Custom PostgreSQL job_queue + Custom Node.js Worker + Resend`)  
> **Run Strategy:** Local-first on Windows (Native PostgreSQL, no Docker) -> Gate-1 Verified -> Hybrid Cloud Test / Company Pilot

---

## 1. Vision & Guiding Principles

**CloudAlert** combines **DevOps Reliability Monitoring** (failed deployments, post-release regressions, resource exhaustion, dependency timeouts, expiring TLS certificates, and silent service crashes) with **CloudSpend FinOps** (explaining why cloud bills changed and routing unowned spend/alerts to the right team).

### Core Engineering Philosophy
1. **Build Your Own Core Logic, Reuse Risky Transport:** Implement your own `job_queue`, scheduler, health/heartbeat/silence detectors, incident engine, transactional outbox, retry engine, and idempotency directly in TypeScript + PostgreSQL. Delegate actual email transport (SMTP/SPF/DKIM/DMARC/reputation) to **Resend** behind a replaceable adapter.
2. **Host-Agnostic Raw PostgreSQL (`pg`, No ORM, No Docker):** Use parameterized SQL via `pg` and plain sequential `.sql` migrations. Develop locally on **native Windows PostgreSQL** (no Docker Desktop 2–4 GB RAM tax, no cold starts or free-tier polling limits) while staying deployable to any Postgres host later via `DATABASE_URL`.
3. **1 Codebase, Separate Processes:** Next.js (web/APIs) and the monitoring worker share `src/modules/` and `src/database/`, but run as **independent Node.js processes** so long-running checks and retries never block the UI or HTTP routes.
4. **One Shared Spine:** DevOps alerts and CloudSpend costs connect to the same `TEAM`, `SERVICE`, `ENVIRONMENT`, and `DEPLOYMENT` records.
5. **Security & Reliability From Day 1:** Admin-only UI/API auth, HMAC webhook verification, scoped ingest keys, outbox claim leases (`locked_until`), and silence detection are built into **Step 1–4**, not deferred.

---

## 2. Complete Feature Roadmap

### A. DevOps Reliability & Alerting Features

All DevOps features follow one reliable notification contract:
* **1 Dashboard Incident** per active fingerprint (updated in place while ongoing)
* **1 Opening Email** when entering `FIRING` (committed atomically into `notification_outbox`)
* **1 Recovery Email** when returning to healthy (`RESOLVED`)
* **Crash-Safe Delivery:** Outbox rows freeze rendered email content, use `locked_until` claim leases for worker crash recovery, bound automatic retries within Resend's 24-hour `Idempotency-Key` window, and surface failed deliveries on the dashboard.
* Every email includes: **Service**, **Environment**, **Notification ID**, **Timestamp**, **Probable Cause / Correlated Deploy or Dependency**, and **Direct Links** to the chart and logs.

| # | Feature | What the Engineer Sees | Primary Signal Source |
| :--- | :--- | :--- | :--- |
| **D6** *(Build First)* | **Complete outage & silence detection** | *"checkout-api stopped responding to /health and telemetry stopped 5 minutes ago."* Distinguishes **Healthy**, **Service Down**, **Collector Silent (`UNKNOWN`)**, and **CloudAlert Worker Down**. | Active HTTP `/health` Probe + `last_telemetry_at` Freshness + External Watchdog (`Machine B`) |
| **D1** | **Failed build or deployment tracker** | *"The checkout-api deployment to staging failed during the database migration."* Shows failed step, commit SHA, author, and direct link to logs. | Verified CI/CD Webhooks (GitHub Actions, GitLab CI) |
| **D2** | **Errors & slow responses after a release** | *"The deployment succeeded, but checkout errors rose from 0.2% to 5%."* Overlays deployment markers on error-rate and latency charts. | Authenticated App Telemetry Middleware |
| **D3** | **Resource exhaustion warning** | *"Database connections reached 92% of the limit and have been rising for 15 minutes."* Tracks DB connections, memory, disk space, and queue backlog. | Authenticated Collector / Metrics Ingest |
| **D4** | **Dependency failure detection** | *"The app is reachable, but the payment provider is timing out."* Shows failing dependency, calling service, and start time. | Outbound HTTP/DB Wrapper + Synthetic Checks |
| **D5** | **TLS certificate expiry monitoring** | *"The TLS certificate for api.example.com expires in 7 days."* Shows affected endpoint, certificate owner, and renewal status. | Pull Worker using Node.js native `tls.connect()` |

---

### B. CloudSpend / FinOps Features

| # | Feature | What It Helps Someone Do | Target Phase |
| :--- | :--- | :--- | :--- |
| **F1** | **Cost-change explanation** | Break period-over-period cost changes (e.g., `+₹12,000`) into **usage**, **price**, and **credit** effects (`+₹8,000 VM usage + ₹4,000 lower credits`), plus any **unexplained amount** reconciling back to source billing entries. | **Phase 1 (After Gate-1 + D1/D2/D5)** |
| **F2** | **Ownership gap queue** | Rank cloud spend with missing or conflicting ownership (`ownership_status != ASSIGNED`) by amount; let leads assign an owner and track unresolved spend. | **Phase 2 (Company Pilot)** |
| **F3** | **Cost per business unit** | Track unit economics (cost per 1,000 successful requests/orders/customers) to separate growth from falling efficiency. | Phase 2 / 3 |
| **F4** | **Release and cost timeline** | Plot deployments beside cost trends so engineers see which release triggered a spend jump. | Phase 2 |
| **F5** | **Shared-cost allocation** | Split shared networking, logging, or platform costs using Finance-approved rules. | Phase 3 |
| **F6** | **Temporary environment expiry** | Assign test/demo environments an owner and expiry date with renew/cleanup notifications. | Phase 3 |
| **F7** | **Time-limited recommendation exceptions** | Record why an apparently idle resource must stay (e.g., DR VM) with a future review date. | Phase 3 |
| **F8** | **Infrastructure change cost preview** | Estimate monthly cost impact on Terraform pull requests before approval. | Phase 3 |

---

## 3. Minimal Custom System Architecture

**One shared TypeScript codebase** runs two independent processes locally (**Next.js App** + **Custom Monitoring/Job Worker**) against **local PostgreSQL**, alongside a tiny stoppable **`demo-service`** and an independent **`Machine B` watchdog**.

```mermaid
flowchart LR
    subgraph Sources["Signal Sources (Authenticated)"]
        Demo["demo-service (node:http /health and Heartbeat)"]
        CICD["GitHub Webhooks (HMAC Signed + Delivery ID)"]
        Collectors["Metrics and Telemetry Collectors (Scoped Bearer Key)"]
        Endpoints["HTTPS Endpoints (TLS Expiry Checks)"]
        Billing["Billing CSV/JSON or GCP BigQuery Export"]
    end

    subgraph Security["Ingestion and Auth Boundary"]
        Verify["HMAC, Delivery Dedup, and Key Hash Check"]
        Auth["Admin Session Auth (Protects Dashboard and APIs)"]
    end

    subgraph AppProc["Process 1: Next.js App and API"]
        UI["Dashboard UI (Services, Incidents, Outbox, Costs)"]
        API["Route Handlers (Ingest, Webhooks, Incident Actions)"]
    end

    subgraph DB["PostgreSQL (Local Native Windows -> Host-Agnostic)"]
        Core["Core Spine, Incidents, and Billing Tables"]
        Queue["Custom job_queue (FOR UPDATE SKIP LOCKED)"]
        Outbox["notification_outbox (locked_until + Frozen Payload)"]
    end

    subgraph WorkerProc["Process 2: Custom Node.js Worker"]
        Scheduler["Interval Scheduler"]
        Monitor["Monitoring Engine (Health, Silence, Outage, Recovery, TLS)"]
        Processor["Job Processor and Outbox Retry Dispatcher"]
    end

    Mailer["Resend API (Replaceable EmailProvider Adapter)"]
    Watchdog["Independent Watchdog (Machine B / External Host / Healthchecks.io)"]

    Demo --> API
    CICD --> Verify
    Collectors --> Verify
    Verify --> API
    UI --> Auth
    Auth --> API
    API --> Core
    API --> Queue
    Scheduler --> Monitor
    Endpoints --> Monitor
    Billing --> Processor
    Monitor --> Core
    Monitor --> Outbox
    Monitor --> Queue
    Queue --> Processor
    Outbox --> Processor
    Processor --> Mailer
    WorkerProc --> Watchdog
```

---

## 4. Locked Technology Stack & Build vs. Reuse Decisions

| Component | Decision | Choice / Implementation | Why |
| :--- | :--- | :--- | :--- |
| **Frontend + Backend** | **Keep** | **Next.js (App Router + TypeScript)** | Single app for admin dashboard, auth, webhooks, and ingest APIs. |
| **Database Driver** | **Custom SQL (No ORM)** | **`pg` (`node-postgres`) + SQL migrations** | Zero ORM abstraction or VS Code LSP RAM overhead; full control over SQL locks and transactions. |
| **Database Engine** | **Local Native PostgreSQL** *(No Neon dependency in code, no Docker)* | **Native Windows PostgreSQL** via `DATABASE_URL` | Runs offline with minimal RAM (~50–120 MB), avoids Docker Desktop (2–4 GB RAM) and cloud cold starts/polling limits; easily points to managed Postgres later. |
| **Job Queue** | **Build** *(No `pg-boss`, no Redis)* | **Custom `job_queue` table + `FOR UPDATE SKIP LOCKED`** | Deep backend learning + zero external queue dependency; handles claiming, `locked_until` crash recovery, retries, and graceful shutdown. |
| **Monitoring & Incident Engine** | **Build** | **Custom TypeScript modules in `src/modules/` + `src/worker/`** | Full ownership of `/health` probes, heartbeat freshness, silence detection, incident state machine, and timeline events. |
| **Transactional Outbox & Retries** | **Build** | **Custom `notification_outbox` + `locked_until` claim expiry** | Incident transitions, timeline events, and pending notifications commit atomically in one Postgres transaction. |
| **Email Transport** | **Keep Initially (Replaceable)** | **Resend** behind `EmailProvider` interface | Avoids building SMTP/SPF/DKIM/DMARC infrastructure while providing 24-hour `Idempotency-Key` support; swappable in one file. |
| **External Watchdog** | **Build Logic + Run Externally (`Machine B`)** | **Custom Watchdog check run from an independent environment** *(or free external ping like Healthchecks.io)* | An internal watchdog inside CloudAlert dies if CloudAlert or your laptop goes down; independence requires a separate machine/runner (e.g., second free host / GitHub Actions cron / Healthchecks.io). |
| **Phase 1 Dashboard Access** | **Admin-Only** | **Signed HTTP-only Admin Session** | Protects all dashboard pages, incident actions, and demo triggers with one clean auth gate. |
| **Package Manager** | **Keep** | **`pnpm`** | Fast installs and compact disk footprint. |

---

## 5. Shared Data Model (Hardened PostgreSQL Schema)

All entities live in sequential SQL migrations under `src/database/migrations/` and share one `pg` connection pool.

```mermaid
erDiagram
    TEAM ||--o{ SERVICE : owns
    TEAM ||--o{ CERTIFICATE : owns
    TEAM ||--o{ BILLING_RECORD : attributed_to
    SERVICE ||--o{ ENVIRONMENT : has
    ENVIRONMENT ||--o{ INGEST_KEY : authenticates
    ENVIRONMENT ||--o{ DEPLOYMENT : receives
    ENVIRONMENT ||--o{ METRIC_BUCKET : records
    ENVIRONMENT ||--o{ ALERT_RULE : monitored_by
    ALERT_RULE ||--o{ INCIDENT : triggers
    ENVIRONMENT ||--o{ INCIDENT : occurs_in
    DEPLOYMENT ||--o{ INCIDENT : suspected_in
    INCIDENT ||--o{ INCIDENT_EVENT : logs
    INCIDENT ||--o{ NOTIFICATION_OUTBOX : queues
    ENVIRONMENT ||--o{ BILLING_RECORD : incurs

    TEAM {
        uuid id PK
        string name
        string alert_email
        string finops_owner_email
    }

    SERVICE {
        uuid id PK
        uuid owner_team_id FK
        string slug
        string name
        string repo_url
    }

    ENVIRONMENT {
        uuid id PK
        uuid service_id FK
        string name
        boolean is_demo
        boolean is_temporary
        string healthcheck_url
        int heartbeat_timeout_seconds
        timestamp last_telemetry_at
        timestamp expires_at
    }

    INGEST_KEY {
        uuid id PK
        uuid environment_id FK
        string key_prefix
        string key_hash UK
        string label
        timestamp revoked_at
        timestamp created_at
    }

    WEBHOOK_DELIVERY {
        string delivery_id PK
        string source
        string event_type
        timestamp received_at
    }

    JOB_QUEUE {
        bigint id PK
        string job_type
        jsonb payload
        string status
        int attempts
        int max_attempts
        timestamp locked_until
        timestamp run_at
        timestamp created_at
    }

    DEPLOYMENT {
        uuid id PK
        uuid environment_id FK
        string commit_sha
        string actor
        string status
        string failed_step
        string log_url
        timestamp deployed_at
    }

    ALERT_RULE {
        uuid id PK
        uuid environment_id FK
        string rule_type
        string metric_name
        float threshold
        int sustained_seconds
        boolean enabled
    }

    INCIDENT {
        uuid id PK
        string fingerprint
        uuid rule_id FK
        uuid environment_id FK
        uuid suspected_deployment_id FK
        string state
        string root_cause_hint
        string summary
        timestamp opened_at
        timestamp last_seen_at
        timestamp resolved_at
    }

    INCIDENT_EVENT {
        uuid id PK
        uuid incident_id FK
        string event_type
        string message
        timestamp created_at
    }

    NOTIFICATION_OUTBOX {
        uuid id PK
        uuid incident_id FK
        string event_type
        string notification_key UK
        string recipient_email
        string subject
        string body_html
        string body_text
        string status
        int attempts
        timestamp locked_until
        string last_error
        timestamp sent_at
        timestamp created_at
    }

    METRIC_BUCKET {
        uuid id PK
        uuid environment_id FK
        string metric_name
        string target_key
        float value
        timestamp bucket_at
    }

    CERTIFICATE {
        uuid id PK
        uuid owner_team_id FK
        string hostname
        int port
        string issuer
        timestamp expires_at
        timestamp last_checked_at
    }

    BILLING_RECORD {
        uuid id PK
        uuid environment_id FK
        uuid owner_team_id FK
        string account_or_project_id
        string provider
        string service_sku
        string invoice_month
        date billing_date
        decimal usage_quantity
        string pricing_unit
        decimal effective_unit_price
        decimal usage_cost
        decimal credit_amount
        decimal net_cost
        string currency
        string ownership_status
        string source_record_ref
        boolean is_sample
    }
```

### Critical Schema Constraints
1. **Partial Unique Index on Active Incidents:** `CREATE UNIQUE INDEX uniq_active_incident_fp ON incidents (fingerprint) WHERE state != 'RESOLVED';` guarantees at most one open dashboard incident per active issue while preserving full historical incidents after recovery.
2. **Outbox Idempotency + Frozen Payload:** `notification_outbox.notification_key` (`<incident_id>:OPENING` or `<incident_id>:RECOVERY`) is unique, and `subject`, `body_html`, and `body_text` are frozen at creation time so Resend retries never trigger a `409 Conflict` payload-mismatch error.
3. **Complete FinOps Inputs (`BILLING_RECORD`):** Includes `usage_quantity`, `pricing_unit`, `effective_unit_price`, `account_or_project_id`, `invoice_month`, `source_record_ref`, nullable `owner_team_id`/`environment_id`, and `ownership_status` (`ASSIGNED | UNASSIGNED | CONFLICT`) to support both **F1** cost decomposition and **F2** ownership gap queues.

---

## 6. Custom Backend Engines (`job_queue`, Monitoring & Outbox)

### A. Custom PostgreSQL `job_queue` Design
Minimal, battle-tested queue mechanics without external services:
```sql
CREATE TABLE job_queue (
  id BIGSERIAL PRIMARY KEY,
  job_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  locked_until TIMESTAMPTZ,
  run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```
* **Atomic Claiming (`FOR UPDATE SKIP LOCKED`):** Workers claim eligible jobs where `(status = 'PENDING' OR (status = 'PROCESSING' AND locked_until < NOW())) AND run_at <= NOW()`, setting `status = 'PROCESSING'`, `attempts = attempts + 1`, and `locked_until = NOW() + INTERVAL '60 seconds'`.
* **Retries & Backoff:** On transient failure with `attempts < max_attempts`, reschedule `run_at` with exponential backoff and reset `status = 'PENDING'`, `locked_until = NULL`. At `max_attempts`, mark `status = 'FAILED'`.
* **Stuck-Job Recovery:** If a worker crashes mid-job, `locked_until < NOW()` automatically releases the job to another worker (or a restarted worker).
* **Graceful Shutdown:** Handle `SIGINT` / `SIGTERM` in `src/worker/index.ts` to finish the active job before closing the `pg` pool.

### B. Deterministic Fingerprinting & Incident State Machine
`fingerprint = sha256(rule_id + ":" + environment_id + ":" + target_key)`

```mermaid
stateDiagram-v2
    [*] --> OK
    OK --> PENDING: Probe failed or heartbeat/metric breached
    PENDING --> OK: Healthy before sustained window
    PENDING --> FIRING: Sustained breach or silence timeout met
    FIRING --> FIRING: Still down/silent (update last_seen_at and timeline, NO new email)
    FIRING --> RESOLVED: Healthy checks and heartbeat restored
    RESOLVED --> [*]: Close incident and queue 1 recovery email
```

### C. Transactional Outbox & Lease Recovery
1. Inside **one `pg` transaction (`BEGIN ... COMMIT`)**:
   * Upsert/update `incidents` (`FIRING` or `RESOLVED`)
   * Insert `incident_events` timeline entry
   * Insert into `notification_outbox` with unique `notification_key` and frozen `subject`, `body_html`, `body_text`
   * Optionally enqueue a `SEND_EMAIL` job in `job_queue` (or let the outbox processor sweep `PENDING` / expired `SENDING` rows)
2. **Worker Claim with Expiry:** Claim rows where `status = 'PENDING' OR (status = 'SENDING' AND locked_until < NOW())` using `FOR UPDATE SKIP LOCKED`, set `status = 'SENDING'`, `locked_until = NOW() + INTERVAL '60 seconds'`, and `attempts = attempts + 1`.
3. **Resend Dispatch:** Send with header `Idempotency-Key: <notification_key>` and keep automatic retries well within **24 hours** (Resend's idempotency retention window).
4. **Dashboard Visibility:** Mark `SENT` (with `sent_at`) on success, or `FAILED` (with `last_error`) after max retries—always visible in the Incident Detail & Dashboard delivery status.

### D. Complete Outage & Silence Detection (`D6`) + Watchdog (`Machine B`)
* **`SERVICE_DOWN`:** Active HTTP `/health` probe fails (timeout, network error, or non-2xx) -> triggers `PENDING -> FIRING` outage incident.
* **`COLLECTOR_SILENT` (`UNKNOWN`):** `/health` is `200 OK`, **but** `NOW() - last_telemetry_at > heartbeat_timeout_seconds` -> opens a `Collector silent` incident instead of falsely assuming healthy.
* **`WORKER_DOWN` (`Machine B` Watchdog):** CloudAlert updates a worker heartbeat timestamp (or pings an endpoint) each cycle. An **independent watchdog process running outside CloudAlert** (e.g., on a separate host, GitHub Actions scheduled check, or free Healthchecks.io ping) alerts if CloudAlert's worker stops checking.

### E. Release & Dependency Correlation
When transitioning into `FIRING`, look back `30–120 minutes` in `deployments` for the same `environment_id` to attach `suspected_deployment_id`, and check whether outbound dependencies are failing while `/health` remains `200 OK` (`DEPENDENCY_FAILURE`).

---

## 7. Security & Ingestion Protection (Built in Phase 1)

1. **Admin-Only Dashboard Auth:** Require signed session authentication across all CloudAlert pages and mutating API routes (`POST/PATCH/DELETE`) from Day 1.
2. **Scoped Collector Keys (`ingest_keys`):** `/api/ingest/heartbeat` and `/api/ingest/metrics` require `Authorization: Bearer <token>`, verified against SHA-256 `key_hash` scoped strictly to one `environment_id`.
3. **GitHub Webhook Verification & Deduplication:** Verify `X-Hub-Signature-256` with `crypto.timingSafeEqual` and deduplicate via `webhook_deliveries(delivery_id PK)` using `X-GitHub-Delivery`.
4. **Demo Isolation:** Simulator endpoints/scripts only operate on environments flagged `is_demo = true`.

---

## 8. Standalone `demo-service` & Zero-Cost Signals

* **`demo-service/server.ts`:** Tiny standalone Node.js (`node:http`) process (~25 MB RAM, instant start/stop) exposing `GET /health` and sending periodic authenticated heartbeats (`POST /api/ingest/heartbeat` using a scoped `ingest_key`) plus toggleable modes (*Healthy*, *Pause Heartbeat Only*, *Buggy Errors*, *Dependency Timeout*, *Stop Process*).
* **Cost-Change Data:** Realistic sample billing entries (`₹` / `$`) populating all `BILLING_RECORD` fields, plus optional GCP BigQuery detailed billing import after Gate-1 passes.

---

## 9. GCP Free Account Strategy (Deferred Until After Gate-1)

You do **not** need a GCP account to complete Steps 1–4 (Gate-1). When ready later:
* Fresh GCP accounts provide **\$300 credits for 90 days** with **no auto-charge** unless you manually upgrade to a paid billing account (card verification still required; in India, international + e-mandate must be enabled).
* **Do not host CloudAlert's database on Cloud SQL** if you want \$0 forever (Cloud SQL is not Always Free and stops after 90 days).
* Use the 90-day GCP trial optionally as a **monitored target** (Cloud Run `demo-service` + BigQuery billing export feeding real data into `F1`).

---

## 10. Build Order: `D6`-First Vertical Slice -> 7-Day Scope -> Pilot

### Phase 1A — Gate-1 Vertical Slice (Build First)

| Order | Build | Done When |
| :--- | :--- | :--- |
| **1** | Next.js + `pg` connection pool + SQL migrations (`teams`, `services`, `environments`, `ingest_keys`, `job_queue`, `incidents`, `incident_events`, `notification_outbox`) + custom worker (`src/worker/`) + Admin login + seed `checkout-api / staging`. | Dashboard displays `checkout-api / staging`, and the worker claims and completes a scheduled job in `job_queue` against the same PostgreSQL DB. *(First git commit)* |
| **2** | Standalone stoppable `demo-service` (`node:http` with `/health` + authenticated heartbeat) + worker `health-check`, `heartbeat`, and `silence-detector`. | Stopping **only** the heartbeat shows `Collector silent`; stopping `demo-service` shows `Service down`. |
| **3** | Transactional state machine (`incidents` + `incident_events` + `notification_outbox` with `locked_until` + frozen payload) + `job_queue` retries + Resend email dispatcher + Incident Detail page. | Repeated failed checks update the **same** incident. Dashboard shows timeline history and `SENT` / `FAILED` email status. |
| **4** | **Gate-1 Acceptance Test:** Stop `demo-service` -> confirm 1 opening email -> restart CloudAlert worker mid-outage -> restore `demo-service` -> confirm 1 incident history + 1 recovery email. Also stop worker to verify external `Machine B` watchdog alert. | All 4 behaviors succeed cleanly with **zero duplicate emails** and independent watchdog detection. |

### Phase 1B — Remaining Week-1 Demo Features (After Gate-1 Passes)
* **D1:** Signed GitHub webhook (`X-Hub-Signature-256` + `webhook_deliveries` dedup) + Failed Deployments view (reuses existing Incident + Outbox pipeline)
* **D5:** Real TLS certificate expiry checker (`tls.connect()`) + Certificates page
* **D2 / D3 / D4:** Metrics ingest (`metric_buckets`) + post-release error/latency chart with deployment markers + resource exhaustion & dependency timeout rules
* **F1:** Cost-Change Explanation (`usage + price + credit + unexplained`) backed by complete `BILLING_RECORD` columns

### Phase 2 — First Company Pilot
* **Company-Owned Runtime:** Deploy Next.js + persistent custom worker onto a company-owned runtime with a **named operator** (never Vercel Hobby, which is non-commercial).
* **Independent Watchdog (`Machine B`):** Hosted in a separate environment/region from CloudAlert.
* **Enterprise Auth & Channels:** Company SSO/RBAC, Slack/Teams alerts, **F2** (Ownership Gap Queue), **F4** (Release + Cost Timeline), and real GCP/AWS billing connectors.

### Phase 3 — Advanced FinOps & Scale
* **F3** (Unit Economics), **F5** (Shared-Cost Allocation), **F6** (Temp Environment Expiry), **F7** (Time-Limited Exceptions), **F8** (Terraform PR Cost Preview).

---

## 11. Project Structure (`src/modules/` Separated From `src/app/`)

> Keeping business modules in `src/modules/` (outside `src/app/`) keeps Next.js App Router cleanly dedicated to UI pages and API routes while sharing domain logic cleanly with `src/worker/`.

```text
CloudAlert/
├── ARCHITECTURE.md
├── package.json
├── .env.example
├── src/
│   ├── app/                               # Next.js UI Pages & API Route Handlers ONLY
│   │   ├── login/page.tsx
│   │   ├── page.tsx                       # Active Incidents, Health Status & Outbox Banner
│   │   ├── incidents/[id]/page.tsx        # Incident Timeline & Email Delivery Status
│   │   ├── services/[slug]/page.tsx       # Error/Latency Charts + Release Markers + Cost
│   │   ├── deployments/page.tsx           # (Phase 1B: D1)
│   │   ├── certificates/page.tsx          # (Phase 1B: D5)
│   │   ├── costs/page.tsx                 # (Phase 1B: F1)
│   │   └── api/
│   │       ├── auth/login/route.ts
│   │       ├── auth/logout/route.ts
│   │       ├── ingest/heartbeat/route.ts  # Scoped Bearer Key Heartbeat (D6)
│   │       ├── ingest/metrics/route.ts    # Scoped Bearer Key Metrics (D2, D3, D4)
│   │       ├── webhooks/github/route.ts   # HMAC-Verified + Deduped Deploy Events (D1)
│   │       ├── incidents/route.ts
│   │       └── worker/health/route.ts     # Exposes Worker Heartbeat for External Watchdog
│   ├── modules/                           # Shared Backend Domain Logic (Used by App + Worker)
│   │   ├── auth/
│   │   │   └── session.ts                 # Signed Session & Password Verification
│   │   ├── security/
│   │   │   ├── ingest-keys.ts             # SHA-256 Bearer Key Verification
│   │   │   └── github-hmac.ts             # X-Hub-Signature-256 & Delivery Dedup
│   │   ├── services/
│   │   │   └── service-repo.ts
│   │   ├── monitoring/
│   │   │   ├── health-check.ts            # HTTP /health Prober
│   │   │   ├── heartbeat.ts               # Authenticated Heartbeat Handler
│   │   │   ├── silence-detector.ts        # Missing Telemetry -> COLLECTOR_SILENT
│   │   │   ├── outage-detector.ts         # Failed Probe -> SERVICE_DOWN
│   │   │   ├── recovery-detector.ts       # Restored Checks -> RESOLVED
│   │   │   └── tls-checker.ts             # (Phase 1B: D5)
│   │   ├── incidents/
│   │   │   ├── incident-service.ts        # Fingerprinting & State Machine Transactions
│   │   │   ├── incident-timeline.ts       # incident_events History
│   │   │   └── correlator.ts              # (Phase 1B: Release & Dependency Correlation)
│   │   ├── notifications/
│   │   │   ├── outbox-service.ts          # Atomic Outbox Insert & locked_until Claiming
│   │   │   ├── notification-service.ts    # Frozen Subject/Body Builder
│   │   │   ├── retry-service.ts           # Exponential Backoff (Bounded < 24h)
│   │   │   └── resend-provider.ts         # Replaceable EmailProvider (Idempotency-Key)
│   │   ├── jobs/
│   │   │   ├── job-queue.ts               # Custom Postgres FOR UPDATE SKIP LOCKED Queue
│   │   │   └── job-processor.ts           # Job Dispatcher & Stuck-Job Recovery
│   │   └── costs/                         # (Phase 1B: F1)
│   │       └── cost-explainer.ts
│   ├── database/
│   │   ├── connection.ts                  # pg Pool + Transaction Helper
│   │   ├── migrate.ts                     # Sequential SQL Migration Runner
│   │   ├── seed.ts                        # Seed Team, checkout-api/staging & Ingest Key
│   │   ├── migrations/
│   │   │   └── 001_initial_schema.sql
│   │   └── queries/
│   └── worker/                            # Process 2: Independent Monitoring & Job Worker
│       ├── index.ts                       # Worker Boot, Polling Loop & SIGINT/SIGTERM Shutdown
│       ├── scheduler.ts                   # Periodic Probe & Silence Check Enqueuer
│       └── watchdog.ts                    # External Machine B Watchdog Script / Ping Helper
└── demo-service/
    └── server.ts                          # Standalone node:http Service (/health + Heartbeat)
```

---

## 12. Ready-to-Build Confirmation

The architecture is now locked on **Next.js + TypeScript + `pg` (raw SQL) + custom PostgreSQL `job_queue` + custom Node.js monitoring/outbox worker + Resend + Admin-only auth**, targeting **Step 1 -> Step 4 (Gate-1)** first.

Before writing Step 1 code, confirm only your local environment details:
1. Is **PostgreSQL** already installed natively on your Windows machine (or should we include exact setup/DB creation instructions in Step 1)?
2. Preferred primary currency for later `F1` cost sample data: **INR (`₹`)** or **USD (`$`)**?
