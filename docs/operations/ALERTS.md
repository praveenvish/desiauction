# Alerts — the five that must exist before beta

> PA-1R Phase 4.4 · 2026-09-05 · closes [PA-1 REPORT](../audits/PA-1/REPORT.md) §20, §42

`docs/56-monitoring.md` lists eight SLOs and an aspirational metrics stack. None
of it is provisioned, and adopting OpenTelemetry is net-new work. This file is
the smaller, buildable thing: **the alerts without which a production incident
is diagnosed from row counts**, each expressed against a signal that already
exists in the code today.

Every one names what it watches, why that number, and what to do. An alert
without an action is a notification, and notifications get muted.

---

## What is actually evaluated today (go-live gate, 2026-09-23)

Until this date none of the five below was evaluated by anything. The
self-hosted stack now provisions the rules from
`ops/platform/observability/grafana-alerting.yml` (Grafana → Loki, scoped to
`project="da-prod"`), delivers them to ONE webhook from `ALERT_WEBHOOK_URL` in
`/srv/platform/.env` (Grafana refuses to start without it),
and restarts unhealthy web/engine containers with `autoheal`. What a log cannot
say is marked, with who owns closing it.

| # | Alert | Provisioned rule(s) | Gap, and who closes it |
|---|---|---|---|
| 1 | Service health | `da-service-unhealthy` (autoheal restarted a container after its `/healthz` liveness check failed — web and engine both; `/readyz` is what the deploy waits on, not what restarts a container) | Whole box down, DNS, TLS: **external uptime check** below — founder |
| 2 | Error rate | `da-error-rate` (>10 error lines / 5 min / service), `da-fatal` (any) | Sentry's own alerting on the DSN — founder, in Sentry |
| 3 | Runner silence | `da-runner-crashloop` (>3 boots / 30 min) | Queue age is not in the logs; `/admin/health` shows it. A stuck-but-alive runner is still found by a person |
| 4 | Engine liveness | `da-engine-unhealthy` (page) + `da-fatal` | "During a live window" is not in the logs, so it pages on EVERY engine restart |
| 4a | Engine halted an auction | `da-engine-halted` (page): any `… — auction halted` line from the engine (replay failed, projection mismatch). Added 2026-09-29: a halt is ONE error line, so the error-rate rule never saw it | — |
| 4b | Engine getting slow | `da-engine-slow-command` (ticket): any `SLOW COMMAND` line (a command over 1 s; the web tier gives up at 2 s) | — |
| 4c | Results not announced cleanly | `da-auction-announce` (ticket): any `auction.announce_*` line from web — telling the players failed, or had to be recovered on a retry | — |
| 4d | Engine restarted during a live auction | `da-engine-restart-live` (page): the engine booted and found a live or paused auction (`rehydrated in-flight auctions`, or `auction rehydration failed`). Added 2026-12 (audit OPS-02): an engine killed for memory and restarted by Docker writes no fatal line, so rules 4 and 2 never saw it | A live PRACTICE room also triggers it |
| 5 | Webhook refusals | `da-webhook-5xx` (page), `da-webhook-4xx` (>3 / 15 min) from Caddy's webhook-only access log | — |
| 6 | Backups | `da-backup-failed`, `da-backup-stale` (no `BACKUP_OK` in 26 h), `da-mirror-failed`, `da-mirror-stale` (3 h) | Off-box targets — founder (`pgbackrest.env`, `mirror.env`) |
| 7 | Jobs went silent | `da-jobs-failed`, `da-jobs-silent` (no `job.ok` in 15 min) | — |
| 8 | Disk | `da-disk-filling` (page): any filesystem over 85 % by space or inodes. `da-disk-watch-silent` (ticket): no measurement in 30 min. Added 2026-09-29 with the `disk-watch` sidecar | — |
| 9 | Certificates | `da-certificate-renewal` (ticket): Caddy logged an error obtaining or renewing | EXPIRY itself: **external uptime check** below — founder |
| 10 | Sign-in codes not sent | `da-otp-send-failed` (page): more than two `auth.otp_send_failed` lines from web in 10 min. Added 2026-12 (audit OPS-03): every failed sign-in code send — WhatsApp, SMS, or the email provider for email codes — writes one error line with `provider` and `reason`, never the phone, address or code | Phone-change and step-up codes share the line; a single failed send does not page |

Every rule's no-data state is OK: a quiet count and a present heartbeat both
return nothing, which is not an incident.

---

## Why five, and why these

The audit's top production risks were ranked by *detectability*, and the four
worst all shared "Detectability: poor". These five close exactly those:

| Risk (PA-1 §30) | Alert |
|---|---|
| Gateway payments silently never capture | 2 · error rate, and 5 · webhook refusals |
| No observability in the web tier | 1 · service health (the probe that proves logs flow) |
| FinOps job executed twice / runner stopped | 3 · runner silence |
| A bad night nobody hears about | 4 · engine liveness during a live window |

---

## 1 · Service health

**Signal:** `GET /healthz` (liveness) and `GET /readyz` (readiness) on web and
engine. Both exist and are already wired into the compose healthchecks.

**Alert when:** `/readyz` returns non-200 for 2 consecutive minutes on any
service, or `/healthz` fails at all.

**Why:** `/readyz` reflects database reachability; `/healthz` deliberately does
not, so that a database blip pulls an instance from rotation without the
orchestrator killing a healthy process. Alerting on both separately preserves
that distinction — a `/readyz` alert is "we cannot serve", a `/healthz` alert is
"the process is wrong".

**Action:** [AUCTION_NIGHT](AUCTION_NIGHT.md) — the production steps (see the
container state, read its log, restart it). Not TROUBLESHOOTING.md: that page
is about a laptop. If `/readyz` is red across every instance, it is the
database, not the app.

---

## 2 · Error rate

**Signal:** Sentry event volume per service (needs `SENTRY_DSN`, §7.6 of the
checklist), plus `level>=error` lines from the pino loggers now present in all
three services.

**Alert when:** more than 10 errors in 5 minutes from any service, or ANY event
at `fatal`.

**Why:** `fatal` is only emitted where the process is about to die — the engine's
`die()` on lease loss, the runner's unhandled rejection. That is always worth
waking someone. The rate threshold is deliberately loose: this is the first
alert a new production system has, and one that cries wolf gets muted in week
one.

**Action:** the event's `requestId` joins it to every other line from the same
request (`server/logger.ts`).

---

## 3 · Runner silence

**Signal:** `runnerHealthSnapshot().healthy` and `.oldestQueuedAgeMs`
(`packages/financial-operations/src/server/snapshots.ts`), surfaced on
`/admin/health`.

**Alert when:** `healthy` is false for 15 minutes.

**Why this is the subtle one.** The runner has no HTTP surface — deliberately,
because killing it loses nothing, which is why compose gives it no healthcheck. That also means nothing
watches it. Health used to be `dead === 0`, which answers "did anything fail
loudly" and scores a *stopped* runner as perfect: a crashed or never-deployed
runner produces no dead jobs at all. It now also fails when the oldest queued
job has been due more than ten minutes, because queue **depth** cannot tell a
busy platform from a dead one and queue **age** can.

**Action:** restart it. A restart is the health remedy by design — leases expire,
cursors resume, job keys absorb the re-fire.

---

## 4 · Engine liveness during a live window

**Signal:** engine `/healthz` (watchdog tick + DB), plus `auctions.status` — the
platform knows its own live windows.

**Alert when:** the engine is unhealthy **at all** while any auction is `live`
or `paused`. Page, do not ticket.

**Why:** this is the one hour the product exists for, and the failure is
user-visible within seconds: the countdown stops on every screen in the room.
Outside a live window the same condition is a ticket.

**Action:** the single-writer lease is the usual cause. `DEPLOYMENT.md` covers a
wedged lease; note the production database needs the TCP keepalives from
checklist §2 or an orphaned lease is not reaped at all.

### Engine restarted during a live auction

**Rule:** `da-engine-restart-live` (page). **Source:** the engine's own boot:
`apps/engine/src/index.ts` logs `rehydrated in-flight auctions — timers
resumed` only when it starts and finds at least one `live` or `paused` auction,
and `auction rehydration failed` when it could not look.

**Why:** an engine killed by the kernel for memory (limit `ENGINE_MEM`, 768 MB
by default) is restarted by Docker without a `fatal` line and without autoheal,
so nothing else here noticed. Every owner's phone shows "Reconnecting" while it
is down.

**Action:** on the host, `docker compose logs --tail 100 engine` in the stack
directory: the lines just before the new boot say why. Nothing at all before it
usually means it was killed from outside; a kill for memory is in the kernel
log: `sudo journalctl -k --since "-1h" | grep -i -E "oom|killed process"`. Tell the auctioneer not to
open the next player until every phone is back, and to check the last result on
the cockpit before carrying on. A deploy does not cause this page unless
`deploy_anyway` was ticked.

---

## 5 · Webhook refusals

**Signal:** non-2xx responses from `/api/webhooks/*`, and the `finops` and
`settlement` error lines those routes now emit.

**Alert when:** any webhook route returns 5xx, or more than 3 consecutive 4xx
from the same provider.

**Why:** these routes fail *closed and quietly* by design — an unconfigured
secret 404s, an unverifiable payload is refused. That is right, and it means a
misconfiguration is invisible without this alert. A run of 401s is a rotated
secret; a run of 404s is a route that thinks it is unconfigured; a 5xx is the
class of defect PA-1 found twice (a write attempted by a role that may not).

**Action:** [SECRET_ROTATION](SECRET_ROTATION.md) for 401s; check the relevant
`*_SECRET` for 404s; for 5xx, `pnpm --filter @desiauction/web posture:verify`
under the production roles reproduces the whole class locally.

---

## 6 · Backups and the off-box copy

**Signal:** the `pgbackrest` sidecar logs `BACKUP_OK`, `BACKUP_FAILED` or
`BACKUP_REFUSED` (repo1 is on this box and nobody accepted that); `minio-mirror`
logs `MIRROR_OK`, `MIRROR_FAILED` or `MIRROR_REFUSED`. Outside the box,
`backup-production.yml` runs `pgbackrest check` and an age check over SSH every
night and FAILS — including when its secrets are missing.

**Alert when:** any failure or refusal; no `BACKUP_OK` for 26 hours; no
`MIRROR_OK` for 3 hours.

**Why:** the absence is the alert. The sidecar used to end every command in
`|| true`, so a backup that failed every night looked exactly like one that
worked, and the nightly workflow reported green with no backup taken.

**Action:** `docker compose logs pgbackrest` (or `minio-mirror`). A
`BACKUP_REFUSED` means `pgbackrest.env` still points at the on-box MinIO —
ops/deploy/README "Backups".

---

## 7 · Jobs went silent

**Signal:** the `scheduler` service logs `job.ok` / `job.failed` for every call
to `/api/jobs/{messages,settlement-coordination,demo-reminders,feedback}`.

**Alert when:** more than two `job.failed` in 15 minutes, or no `job.ok` at all
for 15 minutes (messages runs every 2).

**Why:** each job route is fail-closed and idempotent, so an unscheduled or
misconfigured one is SILENT — a pending message is never retried, the retention
purge never runs, a lost settlement effect never heals. Nothing on the host
called these routes at all until the scheduler existed.

**Action:** `docker compose logs scheduler`. A 404 means the route thinks its
secret is unset — check `FEEDBACK_JOB_SECRET` / `SETTLEMENT_JOB_SECRET` /
`DEMO_JOB_SECRET` in `web.env`. An unreachable web tier shows as a fetch error
and usually arrives with alert 1.

---

## 8 · Disk

**Rule:** `da-disk-filling`, `da-disk-watch-silent`. **Source:** the
`disk-watch` sidecar in the platform stack, one JSON line per filesystem every
five minutes (`ops/platform/observability/disk-watch.sh`).

A full disk stops Postgres (it cannot write WAL), Loki (so the alerts go
quiet) and Docker (it cannot pull the fix) at the same moment. 85 % leaves room
to act.

1. `docker system df` — images and build cache are the usual answer.
   `docker image prune -f` removes untagged images and is safe. `docker image
   prune -a` is NOT: it also removes the previous release's images (a deploy
   keeps the running and the previous release by tag, and only the running one
   is in use), and the host holds no registry login to pull them back, so the
   manual rollback in DEPLOYMENT.md §Rollback would then fail. Use `-a` only
   when the disk is going to stop Postgres otherwise, and know that cost.
2. `du -sh /var/lib/docker/volumes/* | sort -h | tail` — if it is the database
   volume, look at `pg_wal` before anything else. WAL piles up when archiving
   fails, and `da-backup-failed` will be firing too. **Never delete WAL by
   hand.** Fix the archive and Postgres removes it itself.
3. Loki keeps thirty days. If it is the largest volume, shorten
   `retention_period` in `loki.yml` rather than deleting chunks.

## 9 · Certificates

**Rule:** `da-certificate-renewal`. Caddy renews thirty days before expiry and
retries for weeks, so this is a warning with time to spare. The usual causes
are DNS no longer pointing at this host, or port 80 closed. The certificate in
use keeps working until it expires; expiry itself is only visible from outside.

## Outside the box (founder-held)

Grafana runs on the host it watches, so it goes silent exactly when the host
does. One external check covers what no rule on the box can: the machine gone,
DNS broken, a certificate expired, Caddy down.

Configure any external uptime service (UptimeRobot, Better Stack, Healthchecks,
a cron on a second machine) to:

- `GET https://<PUBLIC_DOMAIN>/readyz` every minute — alert after 2 failures;
- `GET https://<ENGINE_DOMAIN>/healthz` every minute — alert after 2 failures,
  as a PAGE (alert 4);
- alert on TLS certificate expiry under 14 days for both hosts;
- deliver to the same phone as `ALERT_WEBHOOK_URL`.

Both probes are public and answer with a status, their checks and the release
version — nothing personal — so an external probe needs no credentials.

Nothing in this repository can create that check or prove it exists: it lives
in a third-party account. Until it is set up and has once rung the phone, a
dead host is silent (audit 2026-12, OPS-02). To prove it: stop nothing in
production; instead point a second monitor of the same service at a URL that
cannot answer (for example `https://<PUBLIC_DOMAIN>/readyz-test-404`), wait for
the alert to arrive on the phone with sound, then delete that monitor.

## Fire a test alert (do this once, and after any change to the webhook)

Every rule above ends in ONE webhook, `ALERT_WEBHOOK_URL` in
`/srv/platform/.env`. Nothing on record shows a message from it ever reaching
the phone (audit 2026-12, OPS-02), so test the last step by hand:

1. Open the tunnel: `ssh -L 3001:localhost:3001 da-vps`, then
   `http://localhost:3001`.
2. Sign in as Grafana's `admin` user with `GRAFANA_ADMIN_PASSWORD` from
   `/srv/platform/.env` (anonymous visitors see alert state only — no logs, no
   changes; ops/platform/README.md "Signing in", which also has the one-time
   reset for an install that predates the variable). _(Not verified on the
   host: the audit could not look at its Grafana.)_
3. Alerting → Contact points → `operator` → **Test** → Send test notification.
4. The phone must make a sound within a minute or two. If it does not, the
   webhook target (ntfy topic, chat bridge…) is the thing to fix, not Grafana.
5. Write the date in PRODUCTION_CHECKLIST.md, "Alert-validation drill".

---

## What is deliberately NOT here

- **Latency SLOs.** `docs/56` promises bid-ack p99 and SOLD→Stage. Nothing
  measures them, and an alert on an unmeasured number is a lie. They arrive with
  a metrics backend, not before.
- **Queue depth as a page.** Depth without age is noise — that is the mistake
  alert 3 corrects.
- **Per-organizer alerts.** At beta scale a human reads the ops board; alerting
  per tenant is how a five-alert page becomes a five-hundred-alert page nobody
  reads.
