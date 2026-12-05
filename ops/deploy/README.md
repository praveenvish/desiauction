# Self-hosted deployment — one DesiAuction environment

Three app containers, one Postgres, and the sidecars that keep it honest —
pgBackRest, an off-box object-storage mirror, and a scheduler for the web
tier's job routes — as ONE Compose stack per environment on a shared host:

| Environment | Directory                          | Compose project | Public network      |
| ----------- | ---------------------------------- | --------------- | ------------------- |
| production  | `/srv/apps/desiauction/production` | `da-prod`       | `da-prod-public`    |
| staging     | `/srv/apps/desiauction/staging`    | `da-staging`    | `da-staging-public` |

TLS, logs, alerts and autoheal are NOT here: they are the host's shared layer,
one of each for every project on the machine — see `ops/platform/README.md`,
and `ops/host/` for how the machine itself is set up.
This directory holds the files that describe it; `docs/operations/DEPLOYMENT.md`
holds the procedure and the rollback decision tree.

## Why images are built in CI, never on the host

The Next.js build peaks at 4–8 GB. Sizing the production box for that means
paying around the clock for capacity used ten minutes a week — and it puts a
compiler on the machine that serves auction night. `deploy-host.yml` builds and
pushes to GHCR; the host only ever pulls.

It also means every deploy passes the same quality gates as `main`.

## Files

| File                            | What it is                                                  |
| ------------------------------- | ----------------------------------------------------------- |
| `docker-compose.production.yml` | The stack. Images pinned by `TAG`, Postgres pinned to 17    |
| `site.caddy`                    | This stack's hostnames, rendered into the shared edge Caddy |
| `jobs/scheduler.mjs`            | The clock for `/api/jobs/*` (see "Scheduled jobs")          |
| `migrator/`                     | The deploy-time DB toolbox image (see "How a deploy runs")  |
| `db/`                           | The Postgres + pgBackRest image                             |
| `*.env`                         | **Not in git.** Created on the host, `chmod 600`            |

`deploy-host.yml` copies the compose file, `site.caddy`, `jobs/` and
`postgresql.conf.d/` to `/srv/apps/desiauction/<env>/incoming` on EVERY deploy.
They are copied into `/srv/apps/desiauction/<env>` only after the preflight,
the freeze, the migrations and the second freeze have passed, and the files
they replace are kept in `previous/` (a refused deploy leaves the live files as
they were). Then `site.caddy` is rendered into `/srv/platform/sites/<stack>.caddy`
and the edge reloads. They are code:
a hand edit on the host is overwritten by the next release, so make it here.

If the container swap fails and the release changes no migration and no grant
(its migration files and `ops/db/create-app-role.sql` are the same as the
previous release's), the deploy puts the previous `TAG` back, and `previous/`
too if the stack files had started to move, waits for `/readyz`, and still
reports the deploy as failed, with what it did, in the run's summary. Otherwise
it stops and prints the manual rollback instead (DEPLOYMENT.md §Rollback).

`compose run` for the gate steps (preflight, freeze, migrate) uses `--no-deps`
whenever `db` is already running, so a changed `db` service in the new compose
file is not recreated before the freeze has answered; it is recreated by the
swap, after every gate.

## The env files the host needs

`init-env.sh` creates all of them ON THE HOST, generating every internal secret
there (database roles, object storage, engine and job secrets, the backup
cipher) and never overwriting a file that exists:

```bash
sudo bash init-env.sh production desiauction.in
```

What only a person can supply is left commented out under a `FOUNDER` marker,
and the script ends by listing it. The split, for reference:

Copy from the production template and split by service:

- `web.env` — the full web environment (see `preflight:production`)
- `engine.env` — `DATABASE_URL` (engine role), `ENGINE_SECRET`, `ENGINE_ALLOWED_ORIGINS`,
  `TRUSTED_PROXY_COUNT=1` (Caddy is in front; without it the per-client socket cap keys on
  Caddy's address and becomes ONE cap of 50 sockets for every live room together),
  `SENTRY_DSN` — the engine refuses to boot in production without either of the last two
- `runner.env` — `DATABASE_URL` (runner role), `FINOPS_*`, `SENTRY_DSN`, and the
  mail settings — `EMAIL_PROVIDER`, `EMAIL_FROM` and `SES_*` (or `EMAIL_API_*` for
  Resend), the same values as `web.env` (docs/EMAIL_INFRASTRUCTURE.md):
  the runner emails every receipt, invoice and correction, and refuses to boot in
  production without a mailer
- `db.env` — `POSTGRES_PASSWORD`, `POSTGRES_DB`
- `minio.env` — `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (read by both `minio`
  and `minio-init`)
- `pgbackrest.env` — the WAL archive repo, read by BOTH `db` and `pgbackrest`
  (off-box — see "Backups")
- `mirror.env` — the off-box copy of the MinIO buckets (see "Backups")
- `migrator.env` — ONE value: `DATABASE_URL` as the database **owner**
  (`postgres://postgres:<POSTGRES_PASSWORD>@db:5432/<POSTGRES_DB>`), used only by
  the deploy's migrate / freeze / grants steps
- `.env` — `REGISTRY`, `TAG`, `DB_TAG`, `PUBLIC_DOMAIN`, `ENGINE_DOMAIN`,
  `S3_DOMAIN`, `COMPOSE_PROJECT_NAME` (`da-prod` / `da-staging`) and
  `COMPOSE_FILE=docker-compose.production.yml` (the deploy adds the last two
  if missing, and refuses a directory whose project name is the other
  environment's), plus any sizing overrides (see "Sizing")

`ENGINE_URL` in `web.env` is `http://engine:4000`: the plain service name
resolves only inside this stack, which is why stacks never share a network.
`pgbackrest.env` sets `PGBACKREST_REPO1_PATH` per environment
(`/pgbackrest/da-prod`, `/pgbackrest/da-staging`) so the two never write into
one repo.

## Sizing

Every service has a memory and CPU ceiling read from `.env`, defaulting to
the production value. Staging sets smaller ones; moving capacity between
stacks — or away from a project that has gone quiet — is an `.env` edit and
`docker compose up -d`, never a file change.

| Knob                                           | Production default | Staging (suggested) |
| ---------------------------------------------- | ------------------ | ------------------- |
| `WEB_MEM` / `WEB_CPUS`                         | 1536m / 2.0        | 768m / 1.0          |
| `ENGINE_MEM` / `ENGINE_CPUS`                   | 768m / 1.5         | 384m / 0.5          |
| `RUNNER_MEM` / `RUNNER_CPUS`                   | 512m / 1.0         | 256m / 0.5          |
| `DB_MEM` / `DB_CPUS`                           | 4g / 2.0           | 1g / 1.0            |
| `PG_SHARED_BUFFERS`                            | 1GB                | 256MB               |
| `PG_EFFECTIVE_CACHE_SIZE`                      | 3GB                | 768MB               |
| `PG_WORK_MEM` / `PG_MAINTENANCE_WORK_MEM`      | 16MB / 256MB       | 8MB / 64MB          |
| `MINIO_MEM`, `PGBACKREST_MEM`, `SCHEDULER_MEM` | 512m, 512m, 192m   | 256m, 256m, 128m    |

These are starting points. Measure a simulated auction night on staging
(`docker stats`) and set each production ceiling at about 1.5× its peak.
Keep `PG_SHARED_BUFFERS` near a quarter of `DB_MEM` and
`PG_EFFECTIVE_CACHE_SIZE` near three quarters.

Stopping staging during a live auction is one command and frees its whole
share: `cd /srv/apps/desiauction/staging && docker compose stop`.

`web.env` must also carry the three job secrets — `FEEDBACK_JOB_SECRET`,
`SETTLEMENT_JOB_SECRET`, `DEMO_JOB_SECRET` (≥16 chars each). The scheduler reads
them from the same file, so they cannot disagree with the routes.

### Object storage lives on this box

`minio` holds player photos and finops artifacts, and `minio-init` creates the
two buckets on every `up`. The web tier and the runner both reach it, which is
the thing a plain filesystem could not do for media: `LocalStorage` writes into
`public/_media` and serves it as a static path, but `public/` is baked at BUILD
time, so a built server never serves what was written there at runtime.

`S3_DOMAIN` needs its own DNS record (e.g. `s3.desiauction.in`) pointing at this
host, exactly like `PUBLIC_DOMAIN` and `ENGINE_DOMAIN`. It has to be a real
hostname rather than the internal `minio:9000`, because an AWS v4 signature
covers the Host header and the browser is the one making the upload request —
an endpoint the browser cannot reach produces signed URLs that are valid and
useless.

The matching app settings, in `web.env` and `runner.env`:

```sh
MEDIA_STORAGE=bucket
MEDIA_S3_ENDPOINT=https://s3.example.in
MEDIA_S3_REGION=us-east-1          # MinIO ignores it; the signer requires one
MEDIA_S3_BUCKET=desiauction-media
MEDIA_S3_ACCESS_KEY_ID=...         # MINIO_ROOT_USER, or a scoped MinIO user
MEDIA_S3_SECRET_ACCESS_KEY=...

FINOPS_ARTIFACT_STORE=bucket
FINOPS_S3_REGION=us-east-1
FINOPS_S3_BUCKET=desiauction-finops
FINOPS_S3_ACCESS_KEY_ID=...
FINOPS_S3_SECRET_ACCESS_KEY=...
```

`MEDIA_PUBLIC_BASE` and `FINOPS_S3_ENDPOINT` are NOT in that list on purpose.
They are derived — the public base from the endpoint and the bucket, the finops
endpoint from the media one, because a single-host deployment has one MinIO.
Both stay overridable; setting either wins. See "Values the domain decides".

### Values the domain decides

Four settings used to be `PUBLIC_BASE_URL` and `MEDIA_S3_ENDPOINT` written out
again in a different shape, and a fact typed twice is how two valid values come
to disagree:

| Derived              | From                                    |
| -------------------- | --------------------------------------- |
| `RP_ID`              | the hostname of `PUBLIC_BASE_URL`       |
| `RP_ORIGINS`         | the origin of `PUBLIC_BASE_URL`         |
| `MEDIA_PUBLIC_BASE`  | `MEDIA_S3_ENDPOINT` + `MEDIA_S3_BUCKET` |
| `FINOPS_S3_ENDPOINT` | `MEDIA_S3_ENDPOINT`                     |

`RP_ID` is why this matters more than tidiness. Nothing compared it to the URL
being served — here or in `preflight:production`, where the only test was "not
localhost" — so a domain typo passed every gate, deployed green, and silently
stopped every enrolled passkey from verifying. No error, no log line, no symptom
except people who cannot get in. An override is now checked against the real
host; a parent domain is still allowed, because that is how one credential
covers subdomains.

`ENGINE_ALLOWED_ORIGINS` is NOT derived: it lives in `engine.env`, a different
process that never sees the web tier's settings. Set it to the same origin as
`PUBLIC_BASE_URL` by hand.

The media bucket is anonymously readable and the finops bucket is not — that
single difference is set by `minio-init` and is what makes a photo load in a
browser while a receipt register stays behind a signed URL.

**MinIO is not backed up by pgBackRest.** That sidecar archives Postgres WAL and
nothing else. `minio-mirror` is what copies `minio_data` off this box — see
"Backups". A player photo is recoverable-ish; a finops artifact is a financial
record.

Each app refuses to boot on bad env, so a missing value fails fast and loudly
rather than at a user's login.

## PITR is the only rollback, and it is wired to the box

Migrations are forward-only. There are no down migrations and there never have
been, so the restore point is the only thing that can undo one. Migration 0058
already dropped `NOT NULL` on both `fixtures` side columns — once one lobby
exists, no image rollback recovers that.

Two things had to be fixed before any of this was true, and both were silent:

**`archive_command` runs inside the DATABASE container**, and `postgres:17-alpine`
has no pgbackrest. Every segment failed with exit code 127. Postgres does not
recycle a WAL segment until it is archived, so the symptom was never "backups
are missing" — it was a disk filling until the database stopped accepting
writes. Measured on the real image: 13 segments stuck `.ready`, 224MB of WAL
against a 64MB target, still climbing. The database image is now built from
`ops/deploy/db/Dockerfile` and carries pgbackrest.

**Archive settings cannot be passed on the postgres command line.** The
entrypoint starts a temporary server with those same flags to run initdb, and
with `archive_mode=on` and no stanza yet its shutdown waits forever for WAL it
cannot archive: "server does not shut down", and a first boot never completes.
They live in `postgresql.conf.d/10-archive.conf`, made live by an initdb script
that runs after initdb and before the real server.

### Backups: off the box, and loud when they are not

**What is automated now, and what is founder-held.** The machinery is all here
and runs on its own; what it cannot do is invent a second place to put the
copies. Those credentials are the founder's.

| Piece                                          | Automated in this stack                                               | Founder-held                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| WAL archive + nightly full/diff (PITR)         | `db` archive_command + `pgbackrest` sidecar                           | an off-box S3 bucket + keys in `pgbackrest.env`                          |
| Object storage copy (photos, finops artifacts) | `minio-mirror`, hourly                                                | an off-box S3 bucket + keys in `mirror.env`                              |
| "Did last night's backup happen?"              | Grafana `da-backup-*` rules; `backup-production.yml` nightly over SSH | `ALERT_WEBHOOK_URL`; `DEPLOY_*` secrets in the `production` environment  |
| The whole machine                              | —                                                                     | Hostinger weekly backup (restores the WHOLE VPS — every project at once) |

**repo1 belongs on a different machine.** A repo on the MinIO beside the
database protects a bad migration, a dropped table, a bug that writes nonsense —
and NOT the loss of the machine, because the backups are on the disk they back
up. So the `pgbackrest` sidecar **refuses to run** when repo1 is the on-box
MinIO (its endpoint equals `S3_DOMAIN`, or is `minio`/`localhost`, or is unset),
logging `BACKUP_REFUSED`, unless `PGBACKREST_ALLOW_ONBOX_REPO=1` says in writing
that this is an interim state. The database's own `archive_command` reads the
same file, so WAL goes wherever the sidecar's backups go.

Any S3-compatible bucket with a **different provider from the host** works.
Production uses **AWS S3 in Mumbai** (ap-south-1) — the data stays in India —
with two versioned, private, encrypted buckets (`desiauction-prod-pitr`,
`desiauction-prod-copies`), a 30-day non-current-version expiry, and an IAM
user that can write and delete-mark but NOT erase versions, so a stolen host
key cannot destroy history. pgBackRest needs TLS for an S3 repo (and the db
image needs `ca-certificates` to verify it). Prove it with
`sudo bash ops/deploy/backup-drill.sh production` from a checkout on the host:

```sh
PGBACKREST_STANZA=desiauction
PGBACKREST_PG1_PATH=/var/lib/postgresql/data
PGBACKREST_PG1_SOCKET_PATH=/var/run/postgresql
PGBACKREST_REPO1_TYPE=s3
PGBACKREST_REPO1_PATH=/pgbackrest
PGBACKREST_REPO1_S3_ENDPOINT=s3.ap-south-1.amazonaws.com   # off-box, India
PGBACKREST_REPO1_S3_BUCKET=desiauction-prod-pitr
PGBACKREST_REPO1_S3_KEY=...
PGBACKREST_REPO1_S3_KEY_SECRET=...
PGBACKREST_REPO1_S3_REGION=ap-south-1
PGBACKREST_REPO1_S3_URI_STYLE=host
PGBACKREST_REPO1_RETENTION_FULL=2
# PGBACKREST_REPO1_CIPHER_TYPE=aes-256-cbc   # recommended off-box
# PGBACKREST_REPO1_CIPHER_PASS=...           # keep a copy OFF this box too
```

**Interim, on-box** (the previous default — the `desiauction-backup` bucket on
this MinIO, reached through Caddy at `S3_DOMAIN` so TLS verification stays on):
the same file with `PGBACKREST_REPO1_S3_ENDPOINT=<S3_DOMAIN>`,
`PGBACKREST_REPO1_S3_BUCKET=desiauction-backup`, the MinIO keys, and
`PGBACKREST_ALLOW_ONBOX_REPO=1`. Every boot then logs a warning that says what
it does not cover.

Changing repo1 on a running system: `docker compose up -d db pgbackrest` so
both read the new file; the sidecar's boot runs `stanza-create` against the new
repo and takes a backup immediately.

**Loud failure.** Every command in the sidecar used to end in `|| true`, so a
backup that failed every night logged one line and looked identical to one that
worked. `stanza-create` is idempotent on its own (an existing, matching stanza
succeeds and changes nothing) — the swallow only ever hid the failures that
matter: an unreachable repo, and a stanza that no longer matches this cluster.
Each nightly run now logs `BACKUP_OK` or `BACKUP_FAILED` and retries a failure in
an hour. Grafana pages on the failure and on the ABSENCE of `BACKUP_OK` for 26
hours; `backup-production.yml` checks the same from outside every night.

**Object storage.** `minio-mirror` copies both buckets to the off-box target in
`mirror.env` every `MIRROR_INTERVAL_SECONDS` (default 3600), logging `MIRROR_OK`
or `MIRROR_FAILED`; unconfigured, it refuses (`MIRROR_REFUSED`) and restarts:

```sh
MIRROR_S3_ENDPOINT=https://s3.ap-south-1.amazonaws.com
MIRROR_S3_ACCESS_KEY=...
MIRROR_S3_SECRET_KEY=...
MIRROR_MEDIA_BUCKET=desiauction-prod-copies/media    # bucket/prefix works
MIRROR_FINOPS_BUCKET=desiauction-prod-copies/finops
```

The finops copy never deletes (artifacts are append-only records, and a delete
here must not reach the only other copy). The media copy DOES propagate deletes:
a photo is deleted for an erasure or a take-down, and a backup that keeps an
erased minor's photo for ever is its own DPDP problem. Turn on versioning on the
target media bucket if you want undelete.

`PG1_SOCKET_PATH` is not decoration. pgBackRest is a local tool: it reads PGDATA
directly and talks to the cluster over libpq, so the sidecar needs the socket as
well as the files. Without it, `stanza-create` fails with "unable to find
primary cluster" and the sidecar loops on an error that looks like a repo
problem and is not.

The sidecar runs `stanza-create` on every boot (idempotent), then `check`, then
a weekly full (Sunday) and a daily differential, each at 04:00 IST (a failed
one retries hourly). On start it reads the newest backup's age from
`pgbackrest info`: if there is none, or it is over 20 hours old, it backs up
once at once (so a restart never leaves a gap that pages `da-backup-stale` or
fails `backup-production`, both at 26 h), then follows the 04:00 IST schedule.
`docker compose logs pgbackrest` says which it did, then "next backup at 04:00
IST". Creating the stanza automatically is
deliberate: the step most likely to be skipped is the one that makes the rest
real. Restoring from it is RESTORE_RUNBOOK "Point-in-time restore".

### What was verified, and how

Against the real compose data plane, from an empty volume:

- first boot reaches healthy, `archive_mode` reads `on` from conf.d
- `pg_stat_archiver` reports archived 5, failed 0
- the sidecar creates the stanza, passes `check`, and takes a full backup
- with a row written AFTER that backup, the entire PGDATA was deleted and
  `pgbackrest restore` brought the cluster back **with that row** — it existed
  only in WAL, so this is point-in-time recovery and not a file copy

That was measured against the on-box repo. Re-run it on the production stanza,
against the OFF-BOX repo, before the first real auction and record the RTO in
RESTORE_RUNBOOK. `pnpm restore:drill` exercises the separate `pg_dump` path, not
this one.

## Scheduled jobs

`/api/jobs/{messages,settlement-coordination,demo-reminders,feedback}` are
doors a scheduler calls — fail-closed (no secret → 404) and idempotent — and
until the `scheduler` service nothing on this host called them: the outbox
never drained after a restart, and the retention purge and the settlement
catch-up sweep never ran. `jobs/scheduler.mjs` runs on the web image's own node:

| Route                               | Every  | Secret (web.env)        |
| ----------------------------------- | ------ | ----------------------- |
| `/api/jobs/messages`                | 2 min  | `FEEDBACK_JOB_SECRET`   |
| `/api/jobs/settlement-coordination` | 5 min  | `SETTLEMENT_JOB_SECRET` |
| `/api/jobs/demo-reminders`          | 10 min | `DEMO_JOB_SECRET`       |
| `/api/jobs/feedback`                | 15 min | `FEEDBACK_JOB_SECRET`   |

Each run logs `job.ok` or `job.failed` (with the HTTP status); a job whose
secret is unset logs `job.disabled` once at boot. A `job.failed` with status 404
means the ROUTE thinks it is unconfigured — the web tier and the scheduler are
reading different values, which can only happen if one container is stale.

## Alerts and logs

Both are the host's shared layer (`ops/platform/README.md`): Alloy ships every
container's logs to Loki labelled `project` + `service`, and the Grafana rules
in `ops/platform/observability/grafana-alerting.yml` watch `project="da-prod"`
— staging never pages. `autoheal` restarts the containers this file labels
`autoheal=true` (web, engine); Postgres is deliberately unlabelled.

## How a deploy runs

`deploy-host.yml` (workflow_dispatch) refuses a commit without a successful `ci`
run, builds and pushes web, engine, finops-runner, **migrator** and db, ships
the stack files, then over SSH on the host:

1. `migrator preflight` — the cross-service env check over web/engine/runner.env
   (blocking for production, advisory for staging)
2. `migrator live-window` — the C-22 freeze; `deploy_anyway` passes
   `DEPLOY_ANYWAY=1` explicitly, and the rooms are still named in the log
3. `docker compose pull`, `migrator migrate`, `migrator roles` (the five
   runtime roles and their grants from `ops/db/create-app-role.sql`, passwords
   read from the service env files — idempotent, so the first deploy onto an
   empty database creates them), `migrator grants`
4. engine swapped, its `/readyz` polled (180 s); then everything else, web's
   `/readyz` polled; runner and scheduler must be running
5. `site.caddy` rendered into `/srv/platform/sites/<stack>.caddy`, the edge
   Caddy connected to `<stack>-public`, validated (a refused file is put back)
   and reloaded

`.env` keeps the old `TAG` until step 4, so a refused deploy leaves the host
exactly as it was. A failure after that prints the one-line image rollback — and
the reminder that it is only safe if the release's migrations were expand-only
(docs/operations/DEPLOYMENT.md §Rollback).

The migrator is a profile-gated service (`--profile ops`) that `up` never
starts. It reaches the database over the compose network, which is why none of
these steps needs a published database port — the thing that made the old
runner-side steps impossible.

## The engine is exactly one process

It claims a Postgres advisory lock at boot and a second instance refuses to
start. `replicas: 1` in the compose file is a statement of fact, not a tuning
choice — scaling it produces a crash loop, by design. Scale the web tier.

The `tcp_keepalives_*` settings on Postgres are load-bearing for the same
reason: a connection severed _without_ a close leaves that lock held by a
backend nobody is using, and every replacement engine refuses to boot. Observed
idle for four hours once. With keepalives a severed holder is reaped in ~60s;
without them, never.
