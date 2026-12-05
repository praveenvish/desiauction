# Deployment Runbook (PRP-1 §2)

Three deployables, one database. Everything below is reproducible from the
repo; founder externals (accounts, credentials, domains) are listed in
[PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md).

## Topology

**ONE SELF-HOSTED HOST — not Vercel, not Fly.** Decided 2026-09-10; the Fly
workflows and `fly.toml` files were deleted 2026-09-11 once `deploy-host.yml`
had replaced them. A workflow that can only ever report a green no-op is worse
than no workflow, and two of them were doing exactly that on every merge.

The reason was cost at pre-revenue scale plus a preference for self-hosting; the
reason it is *safe* is that nothing about the architecture assumed a platform —
the engine was always one long-lived process and Postgres was always the only
stateful component. Vercel could never have hosted two of the three services
anyway: the engine is a long-lived WebSocket server holding a session-level
advisory lock, and the runner is a persistent worker.

Production and staging are two Compose stacks on that host —
`/srv/apps/desiauction/{production,staging}`, projects `da-prod` / `da-staging`,
each with its own database, object store and secrets — beside a shared layer
(edge Caddy, logs, alerts, autoheal) that later projects reuse. The host is
`ops/host/README.md`; the shared layer is `ops/platform/README.md`.

| Unit | Where | Artifact | Workflow |
|------|-------|----------|----------|
| web | self-hosted container | `apps/web/Dockerfile` (standalone output, distroless, non-root) | `.github/workflows/deploy-host.yml` |
| engine | same host, **exactly 1** | `apps/engine/Dockerfile` (distroless, non-root) | same |
| finops-runner | same host | `apps/finops-runner/Dockerfile` (distroless, non-root) | same |
| caddy (edge) | same host, SHARED by every stack | `caddy:2-alpine` via `ops/platform/`; this stack ships `ops/deploy/site.caddy` | TLS is automatic |
| Postgres 17 | same host, built from `ops/deploy/db/Dockerfile` | `packages/db/migrations` + `apps/engine/drizzle` | migrate on release |
| **PITR** | **pgBackRest → an OFF-BOX S3 repo** (`pgbackrest.env`) | `ops/deploy/` | destroy-and-restore, verified 2026-09-11 (on-box repo) |
| Object storage | MinIO-compatible **Silo** (`pgsty/silo`, pinned by digest), same host; `minio-mirror` copies it off-box hourly | `ops/deploy/` | media + finops buckets |
| Scheduled jobs | `scheduler` (web image) | `ops/deploy/jobs/scheduler.mjs` | `/api/jobs/*` on a clock |
| Deploy-time DB work | `migrator` (profile `ops`) | `ops/deploy/migrator/` | freeze, migrate, grants, preflight — on the host |
| Watchdog + alerts | `autoheal`; Grafana-provisioned rules (shared host layer) | `ops/platform/` | webhook to `ALERT_WEBHOOK_URL` |

**Never serve people from `next dev`** — not over a tunnel, a LAN demo or a
staging box (audit SEC-S1). Its pages carry React's debug rows with the raw
result of every query, including names, dates of birth and photo keys the page
itself hides. The dev scripts bind to `127.0.0.1` for that reason; a demo runs
from `next build && next start` (`pnpm --filter @desiauction/web preview`) or a
real deploy.

Postgres is BUILT rather than pulled: `archive_command` runs inside the database
container and `postgres:17-alpine` has no pgbackrest, so every WAL segment failed
and the disk would have filled until writes stopped. See `ops/deploy/README.md`.

The backup repo belongs OFF the box: a repo on the disk it backs up protects a
bad migration and NOT the loss of the machine. The `pgbackrest` sidecar refuses
an on-box repo unless `PGBACKREST_ALLOW_ONBOX_REPO=1` is set as a written
interim — ops/deploy/README "Backups" has both configurations and the table of
what is automated versus founder-held.

The stack is described in `ops/deploy/` — see its README for the env-file split
and why images are built in CI rather than on the host.

**Object storage runs Silo, not upstream MinIO (2026-09-27).** MinIO withdrew
every public image — Docker Hub on 2026-09-11, then quay.io, which now returns
401 to anonymous pulls — so the digests pinned before were unreachable and
neither `docker compose up` locally nor a fresh production host could start
object storage. [Silo](https://github.com/pgsty/silo) (`pgsty/silo`, `pgsty/mc`)
is the community-maintained fork of MinIO (AGPL-3.0, CVE backports, not
affiliated with MinIO, Inc.). It keeps the S3 API, the `MINIO_*` env vars,
`server /data`, `mc ready`, `/minio/health/live` and the on-disk format, so the
`minio` / `storage` services, their volumes, `minio.env` and every `mc` script
are unchanged. Verified against the real `minio-init` script: buckets created,
anonymous `GetObject` on media = 200, anonymous list of media = 403, anonymous
read of finops = 403. Both images are pinned by multi-arch digest; bump them
deliberately (read the Silo release notes), never by tag.
Fallback if Silo stalls: `cgr.dev/chainguard/minio` + `cgr.dev/chainguard/minio-client`
(server image has no `mc`, so the healthcheck would need changing).

`deploy-host.yml` is `workflow_dispatch` only. It refuses a commit that has no
successful `ci` run, builds every image in CI (never on the production host),
and then does ALL of its database work **on the host** over SSH, in the
`migrator` image on the compose network: the production database publishes no
port, so the old runner-side freeze check, migrations and grant gate could not
reach it at all. On the host it runs preflight → live-window freeze → migrate →
grants, swaps the engine first so its single-writer lease is handed over
cleanly, and fails the job unless `/readyz` answers on the new engine and web
within 180 s. ops/deploy/README "How a deploy runs" has the step list.

On a production deploy that has passed `/readyz`, the last step tells IndexNow
(Bing, Yandex, Seznam, Naver) what the release changed: every page that is new
or whose sitemap `<lastmod>` moved since the snapshot taken before the swap,
plus the homepage (`scripts/indexnow-announce.mjs`). It exits 0 on every path,
so it can never fail a deploy. Season pages are announced by the app itself
when an organizer publishes or unpublishes them.

**The first deploy onto an empty database** passes the freeze on its own: an
unmigrated database has no `auctions` table, which the check reads as "nothing
can be live" (any other error is still a refusal). The deploy then creates
the five runtime roles itself (`migrator roles`, between migrate and grants:
`ops/deploy/migrator/run.sh`, passwords read from the service env files), so
there is no hand step and no re-run.

### Required status checks (branch protection — set by hand)

Nothing in this repository can switch branch protection on; it needs a token
with admin rights and is a GitHub settings change. Protect `main` and require
these checks, by the names GitHub shows for them:

- `quality`
- `integration`
- `e2e`
- `image (web)`, `image (engine)`, `image (live)`, `image (finops-runner)`,
  `image (migrator)`, `image (db)` — each one now also boots its image and
  waits for it to be ready (`scripts/ci-boot-image.sh`). `image (live)` was
  missing from the protected list as of December 2026 (audit OPS-09); adding it
  is a GitHub setting only the founder can change.
- `secrets-scan`
- `pr-title`

Also: require branches to be up to date before merging, and disallow force
pushes to `main`. `deploy-host.yml` independently refuses any commit without a
successful `ci` run, so the gate holds even for a dispatch from a branch — but
protection is what keeps a red commit off `main` in the first place.

## Database bootstrap (fresh environment)

1. The `db` service in the compose stack IS the instance (Postgres 17 with
   pgBackRest; PITR once `pgbackrest.env` points at the off-box repo).
2. Run migrations as the owner role. The first `deploy-host.yml` run does this
   on the host (`migrator migrate`); by hand on the host:
   `docker compose --profile ops run --rm migrator migrate`
   (from a checkout with a reachable owner URL:
   `pnpm --filter @desiauction/db db:migrate && pnpm --filter @desiauction/engine db:migrate`)
   (journal pitfall: any NEW migration needs its `when` bumped past the
   hand-spaced future dates or drizzle silently skips it).
3. Create runtime roles — **all four passwords, or the script aborts**:

   ```sh
   psql -v ON_ERROR_STOP=1 \
     -v app_password=… -v system_password=… \
     -v engine_password=… -v runner_password=… \
     -v live_password=… \
     -f ops/db/create-app-role.sql
   ```

   Creates `desiauction_app` (non-BYPASSRLS; the web tier's default pool),
   `desiauction_system` (BYPASSRLS, least-privilege; invite token paths),
   `desiauction_engine` and `desiauction_runner` (service writers).

   The two-variable form this runbook used to print was **wrong**. The script
   sets `\set ON_ERROR_STOP on`, so a missing `:'engine_password'` aborts it at
   the engine-role statement: the engine and runner roles were never created,
   and neither were the `finops_events` and append-only ledger revokes that
   follow. A DR restore that followed the old command came back up without its
   writer roles (audit 2026-08-18, P1-3).

   RE-RUN this file after any migration that adds a table or a write path. The
   app role now also carries `ALTER DEFAULT PRIVILEGES`, so tables created later
   by the migration role are reachable without a re-run — but the engine and
   runner grants are deliberately enumerated and do not self-extend.

4. Verify the posture, both probes:

   ```sh
   pnpm --filter @desiauction/web grants:verify   # DATABASE_URL, roles must exist
   APP_DATABASE_URL=… pnpm --filter @desiauction/web rls:verify
   ```

   `grants:verify` asserts a declared grant manifest against the real roles and
   exits 1 on drift; it exists because the recipe silently fell twelve
   migrations behind the code and the engine lost `UPDATE` on `registrations` —
   the table every sale writes (audit 2026-08-18, P0-1). `rls:verify` must print
   `RLS VERIFICATION PASSED`. Both now run in CI (`.github/workflows/ci.yml`).

## Environment variables

Per app `env.ts` is the authority (each app refuses to boot on bad env; check
with `pnpm env:check`). Web: `DATABASE_URL` (app role), `SYSTEM_DATABASE_URL`
(system role), `ENGINE_URL`, `ENGINE_PUBLIC_WS_URL`, `ENGINE_SECRET`,
`RP_ID`/`RP_ORIGINS` (WebAuthn — must match the public domain), `SENTRY_DSN`.
Engine: `DATABASE_URL` (writer credential), `ENGINE_SECRET`, `PORT`,
`SENTRY_DSN`. Runner: `DATABASE_URL` (writer credential), `RUNNER_TICK_MS`,
`SENTRY_DSN`, `FINOPS_*`, and the mailer — `EMAIL_API_ENDPOINT`, `EMAIL_API_KEY`,
`EMAIL_FROM` (optionally `EMAIL_PROVIDER`). Live: `LIVE_DATABASE_URL` (the
`desiauction_live` role — it reads only through `live_snapshot` /
`live_history_entry`, migration 0127), `LIVE_ALLOWED_ORIGINS`,
`TRUSTED_PROXY_COUNT`, `LIVE_MAX_SOCKETS`. **Hosts created before F07** replace
`SYSTEM_DATABASE_URL` in `live.env` with `LIVE_DATABASE_URL` and a new password
(`openssl rand -hex 24`); the next deploy's `migrator roles` creates the role
from it, and the preflight refuses a `live.env` still on the system role. The runner drains `dispatch.send`, so
it is the process that emails every receipt, invoice and correction; a
production runner refuses to boot without all three or with
`EMAIL_PROVIDER=dev` (the filesystem outbox that used to swallow every document).

Added after RC-1. That open item is **closed** (re-verified 2026-08-30): every
variable below now appears in `.env.example`, commented out and annotated with
the reasoning that governs it, alongside this table and
[PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md) §3/§9. The note that used to
stand here — "none of these is in `.env.example` yet", dated 2026-08-19 — was
true when written and is not any more. Each app's `env.ts` remains the authority
for validation; `.env.example` documents, it does not enforce.

| Variable | App | Required | Why |
|---|---|---|---|
| `RAZORPAY_KEY_ID` | web | only if taking payments | Gateway client id. |
| `RAZORPAY_KEY_SECRET` | web | only if taking payments | Gateway secret. |
| `RAZORPAY_WEBHOOK_SECRET` | web | only if taking payments | Keys the HMAC on `/api/webhooks/razorpay`. **Unset ⇒ the route 404s** — fail-closed, like the two SMS webhooks. Set it and payment capture cannot complete; leave it unset and callbacks are refused rather than trusted. Minimum 16 chars (`apps/web/src/env.ts`). |
| `ENGINE_ALLOWED_ORIGINS` | engine | **yes in production** | Comma-separated browser origins allowed to open the spectate WebSocket. A ticket authorises an *auction*, not a *page*, so unset means any origin can open a socket with a scraped ticket. Unset = "do not check", correct only for local dev and native clients. |
| `CSP_ENFORCE` | web | optional (unset = the nonce policy is report-only) | `1` enforces the script policy (audit SEC-02). Set it only by the one step in [PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md) §7 "Enforce it": read the `csp.violation` log first, outside any auction window. |
| `WS_MAX_SOCKETS_PER_ROOM` | engine | optional (default 2000) | Per-auction spectator socket ceiling (room sockets are bounded per address); a DoS bound, not a product limit. |
| `WS_MAX_SOCKETS_PER_IP` | engine | set by `init-env.sh` (200; default 200) | Per-client-address ceiling for the room's own sockets: auctioneer, board, owners (tickets that see every purse or their own team's). A hall on one Wi-Fi is one address. |
| `WS_MAX_SPECTATOR_SOCKETS_PER_IP` | engine | set by `init-env.sh` (500; default 500) | Per-client-address ceiling for spectator sockets (a ticket that sees no purse), counted separately so spectators can never crowd out the room (audit 2026-12 SEC-05). Hosts created before this: the defaults apply once the new engine is deployed; to pin them, add both lines to `engine.env` and restart the engine outside an auction. |
| `WS_COMPRESSION` | engine | `init-env.sh` sets `on` (default `off`) | `on` compresses live-room frames (permessage-deflate, about 32 KB of memory per spectator). Measured 2026-09-29 on a 250-player night with 250 spectators: 46.9 to 8.1 KiB per spectator per bid, delivery to the last spectator 39 to 50 ms; a 40-bid burst settled in both modes at every size up to 1,000. At 1,000 spectators delivery slows from 130 to 180 ms. Measured again 2026-12-05 on a 100-player night (audit ARCH-06, `perf-scale.ts` spectator phase at 100 lots, three runs each, on a heavily loaded machine): 16.6 to 3.1 KiB per spectator per bid at 100 spectators (21.2 to 4.1 at 200); delivery to the last spectator 46-180 ms off, 55-112 ms on; a 40-bid burst settled in 1.8-3.6 s off, 1.8-4.2 s on, every spectator still attached. Re-measured the same evening on a quieter machine (three alternating runs each; no context takeover in both directions, as it has been since the option shipped): 16.6 to 3.0 KiB per spectator per bid at 100 spectators, 21.2 to 4.0 at 200; delivery to the last spectator 29-42 ms off, 34-45 ms on; a 40-bid burst settled in 0.9-1.1 s off, 1.0-1.2 s on. Hosts created before this keep their `engine.env`: add the line after a rehearsal, and restart the engine outside an auction. |
| `EMAIL_API_ENDPOINT` | web **and runner** | **all three or none** (runner: **required in production**) | Provider send endpoint (`https://api.resend.com/emails`). |
| `EMAIL_API_KEY` | web **and runner** | **all three or none** (runner: **required in production**) | Provider key, sent as a bearer token. |
| `EMAIL_FROM` | web **and runner** | **all three or none** (runner: **required in production**) | Envelope sender, e.g. `DesiAuction <no-reply@mail.desiauction.in>`. On the **sending subdomain**, never the root — the root's reputation carries the statutory `privacy@` and `navrangi@` mailboxes. Miss any one of these three and `transactionalMailer()` returns `UnconfiguredMailer`, which reports `"unconfigured"` rather than pretending to send. |
| `EMAIL_REPLY_TO` | web | optional | Where a human reply lands (`support@desiauction.in`). Deliberately outside the three-way check above: absent, someone replying to a receipt is talking to a wall, but the provider is still configured. See [EMAIL_SETUP](EMAIL_SETUP.md). |
| `EMAIL_PROVIDER` | web, runner | optional (default `auto`) | `auto` = the real mailer when all three are set; `http` = the real mailer, refuse to boot without it; `dev` = the dev inbox (web) / filesystem outbox (runner). Refused in production in both. The runner's values must match web's: the web tier's `/api/webhooks/delivery-status` confirms what the runner sent. |

`ENGINE_SECRET` gained two boot-time rules (`apps/engine/src/env.ts`): it must be
**≥ 32 characters in production**, and the repo's `dev-engine-secret` default is
**refused outside `development`/`test`** — a staging box is on the internet too,
and the default is written down in this repository. 32 is the width of the HMAC
these secrets key, so anything shorter weakens the spectate ticket, not just the
header.

## Pre-deploy checklist

The workflow now automates items 1, 4 and 5 on the host and fails the deploy on
them; the rest are decisions only a person can make. Run in order; any failure
stops the deploy.

1. Preflight — `deploy-host.yml` runs it on the host over the real split env
   files (`migrator preflight`). By hand:
   `node scripts/preflight-production.mjs --env=web.env --engine-env=engine.env --runner-env=runner.env`.
   A FAIL means do not deploy.
2. **Does this release ship a migration?** `git diff --name-only <deployed-sha>..HEAD -- packages/db/migrations apps/engine/drizzle`. The answer decides the whole rollback plan below, so establish it *before* deploying, not during the incident.
3. **Record the restore point.** Write down the PITR timestamp (or take the labelled dump) taken immediately before the migration step, and put it in the deploy note alongside the currently-deployed image id. Migrations are forward-only; this timestamp is the only thing that can undo one. A deploy with a migration and no recorded restore point has no rollback path at all.
4. `pnpm --filter @desiauction/web grants:verify` against the target database if the release adds a table or a write path.
5. Confirm no auction is LIVE (C-22). The deploy runs this on the host and
   refuses on a live or paused auction, on one announced to start within 120
   minutes (or announced up to 180 minutes ago and not yet started), and on a
   real auction that is scheduled on a season with no auction start time set
   and was created, or changed (its newest event), in the last 7 days — it
   could start at any moment. The refusal names the season and the auction:
   set the season's start time, or abort an auction that is not going to
   happen. An older one does not count, so a forgotten auction cannot hold
   deploys for ever. By hand on the host:
   `docker compose --profile ops run --rm migrator live-window`. An unreachable
   database is also a refusal: it is not evidence the room is empty.
   Two overrides, both recorded in the run summary: `deploy_despite_unannounced`
   waives ONLY the no-start-time refusal (when you have checked that auction is
   not about to start) and never a live, paused or imminent one;
   `deploy_anyway` waives everything and is for when the engine is already
   broken and the deploy is the repair.
6. **When the roles or grants changed in this release** — a new table, a new
   write path, a `create-app-role.sql` edit — run the rehearsal against a
   database with the target's roles:
   `pnpm --filter @desiauction/web rehearsal`. It drives a whole night through
   `desiauction_app`, `desiauction_engine` and `desiauction_runner` at once,
   which is the only check that exercises the recipe as a *system* rather than
   table by table. The recipe has silently rotted twelve migrations behind the
   code once already (FINAL-PRR P0-1).

## Release order

One workflow, one order, on the host: migrate → engine (then its `/readyz`) →
web, runner, scheduler and the rest (then web's `/readyz`, and runner and
scheduler running). Dispatch `staging` first, then `production` with the SAME
commit — both are gated on that commit's `ci` run.

Never deploy the engine during a live auction window: the engine recovers all
state from the event log (measured 29 ms replay at 2,500 lots), but spectator
sockets drop and reconnect. The C-22 live-window check enforces this.

### The engine is ONE process, and the database now enforces it

The engine is the single mutation authority, and that was once guaranteed only
by platform configuration plus the discipline not to scale it — which is exactly
why it is no longer guaranteed that way. Compose declares `replicas: 1`, but
that is a statement of intent, not the enforcement. As of the 2026-08-26 audit it is enforced:
at boot the engine claims a **Postgres session-level advisory lock**
(`apps/engine/src/single-writer.ts`) and **a second instance refuses to start**,
exiting non-zero with `the single-writer lease is held elsewhere`.

Operationally this means:

- **`docker compose up --scale engine=2` will not give you two engines.** The
  second container crash-loops on purpose. Scale the WEB tier for capacity; the
  engine is deliberately not horizontally scalable.
- **Rolling deploys still work.** The lock is released when the old process's
  SESSION ends. On graceful SIGTERM it is handed back explicitly and a
  replacement claims it immediately — no lease table, no expiry to wait out.
- **A severed connection is different, and this page used to get it wrong.** It
  claimed a hard kill is fine because "Postgres drops it with the session" — the
  conclusion is right but the reason does not reach far enough. A killed process
  has its sockets closed by the kernel, so `kill -9` genuinely does free the
  lease at once (re-verified 2026-08-31: the replacement booted immediately).
  What wedges the lease is a connection severed **without** a close — the
  database host or VM restarting, a laptop sleeping, a NAT entry expiring, a
  network partition. The server hears nothing, keeps the backend open, and keeps
  honouring its lock. Observed 2026-08-31 after a Docker Desktop restart: the
  backend held the lease **idle for four hours** and every replacement refused to
  boot. Only the database can notice this, and only if told to probe:

  ```
  tcp_keepalives_idle = 30
  tcp_keepalives_interval = 10
  tcp_keepalives_count = 3
  ```

  Set on the local container (`docker-compose.yml`) and **required on every
  deployed database**. With it a severed holder is reaped in ~60s; without it,
  never. A managed Postgres that does not expose these settings needs the manual
  recovery below kept to hand.
- **A brief overlap window is normal** during a deploy: if the new instance
  starts before the old one has exited, it exits 1 and the platform retries.
- **Telling the two apart is the engine's job, not yours.** A refusal names the
  holder and says which case it is. A live second instance reads
  `another engine instance already holds the single-writer lease (pid N, active)`
  — stop the old machine, never the lock. An orphan reads
  `the single-writer lease is held by an ORPHANED postgres backend (pid N, idle
  for Ns)` and prints the exact recovery. The threshold is 60s idle, six missed
  re-assertions of a 10s cadence; a live engine can never reach it.
- **Manual recovery from an orphaned lease.** Only after confirming no engine
  process is running:

  ```sql
  select l.pid, a.state, a.backend_start
    from pg_locks l join pg_stat_activity a using (pid)
   where l.locktype = 'advisory' and l.classid = 233118225::oid and l.objid = 1::oid;
  select pg_terminate_backend(<pid>);
  ```

  Terminating the backend of a **live** engine hands the gavel to a second
  writer mid-auction. Confirm the process is gone first.
- **The lease is re-checked every 10s.** If the engine loses it (its connection
  dropped and another instance took over), the process exits rather than keep
  closing lots it may no longer own — a dead engine is safer than a second one.

## Rollback

**Migrations are forward-only.** There are no down migrations in
`packages/db/migrations` and there never have been — `docs/auction/RUNBOOKS.md`
§10 says so, and it is the correct document. Release documentation written at
RC-1 claimed rollback was "a pure app-image swap with no schema step"; that was
true of PX-2…PX-11 and stopped being true immediately afterwards, when
migrations 0015–0026 shipped — `0019_tournaments.sql` renames `seasons` →
`tournaments` and **drops** `year` (audit 2026-08-18, P1-2). Rolling the image
back does not undo any of that.

So the operator's first question is never "how do I roll back", it is **"did
this release ship a migration?"** (pre-deploy checklist item 2).

### Decision procedure

1. **No migration in this release** → roll the image back and stop.
   - All three: set `TAG=` to the previous image tag in `/srv/apps/desiauction/<env>/.env`
     on the host and `docker compose up -d`. Images are immutable and every
     build is tagged with its commit, so the previous release is still in the
     registry. State lives in Postgres, not the container. When the container
     swap itself fails and the release changes no migration and no grant
     (`ops/db/create-app-role.sql`), `deploy-host.yml` now does this by itself (with the previous stack files from `previous/`),
     waits for `/readyz`, and writes "ROLLED BACK" in the run's summary; the
     deploy is still marked failed. In every other case a failed deploy prints
     the command with the previous tag filled in.
   - Leave `DB_TAG` alone — it tracks the database Dockerfile, not the release,
     and rolling it back would restart Postgres for no reason.
   - This is the safe, boring case, and most releases are it.

2. **The release shipped a migration** → an image rollback is only safe if the
   previous image can still run against the new schema. That is true when the
   migration was written **expand/contract**: expand (add the new column/table,
   backfill, dual-write) ships and deploys *before* the code that needs it, and
   contract (drop the old column, rename, add the NOT NULL) ships in a *later*
   release, after the previous image is no longer a rollback target. If the
   release you are rolling back is an expand-only one, roll the image back
   normally — the extra schema is inert to the old code.

3. **The migration was destructive** (a rename, a drop, a narrowing constraint —
   `0019_tournaments.sql` is the worked example) → there is no image rollback.
   The old image will fault on the first query against the renamed or dropped
   object. The plan is **restore to the pre-deploy restore point** recorded in
   the deploy note, per
   [DISASTER_RECOVERY](DISASTER_RECOVERY.md) — a restore is a prefix, never a
   splice (finops RUNBOOKS §4), so everything written after that point is lost
   and must be re-established from the event logs where it can be.
   Rolling *forward* with a corrective migration is usually faster and is the
   preferred answer whenever the defect is not corrupting data.

### After a failed swap that was not rolled back: fixing forward

When the swap fails and the deploy does NOT roll back (a migration or grant
change, or the automatic rollback itself failed), `.env` on the host keeps
`TAG=` **the failed release**, and `previous/` holds the last good stack files.
The printed manual command names the last good tag — use it if you want the
old release back. If instead you fix forward (push a fix, let `ci` pass, deploy
again), know that the next deploy reads its "previous release" from `.env`: its
rollback target, its `previous/` snapshot and any manual command it prints all
name the FAILED tag, not the last good one. So before dispatching the fix,
either put the last good release back with the printed command (then the fix
deploy's rollback target is good again), or accept that if the fix also fails
its swap, the automatic rollback would restore the broken release — in that
case read the summary and roll back by hand to the last good tag, which is in
the failed run's summary.

### The honest state of option 3

The restore point that option 3 depends on is pgBackRest PITR
(RESTORE_RUNBOOK "Point-in-time restore"). The machinery is in the stack and the
OFF-BOX repo is provisioned and in use (S3 Mumbai, 2026-09-29,
[PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md) §2): `backup-production`
checks every night that WAL archives and that a backup under 26 hours old
exists. What has **not** been done is a restore from it: the one PITR restore
on record was against the on-box repo on a test database (ops/deploy/README
"What was verified"), and the production drill
(`sudo bash ops/deploy/restore-drill-production.sh production`) is still open
(RESTORE_RUNBOOK "Rehearsal record"). `pnpm --filter @desiauction/web
db:restore-verify` proves only that `pg_dump` → `pg_restore` is
row-count-lossless on a locally dumped database. Until the production drill is
run and recorded, a release containing a destructive migration has **no proven
rollback path** and should not be deployed into a live beta window.
