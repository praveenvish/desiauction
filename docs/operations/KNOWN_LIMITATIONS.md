# Known Limitations — Public Beta (RC-1)

Honest, current-state limitations of the platform entering controlled public
beta. None is a defect; each is a deliberate boundary or a founder-external
dependency. Track closure in [PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md).

## Provider dependencies (founder-provisioned)

| Area | State | Impact | Closure |
|------|-------|--------|---------|
| Sign-in | **Production sign-in is email-only today** (a sign-in code by email). Phone sign-in codes go by WhatsApp when `OTP_PROVIDER=whatsapp`; SMS (`msg91`) is built and dormant, not go-live-critical (founder decision 2026-09-23). | A person without a reachable email address cannot sign in. | Phone sign-in needs the WhatsApp setup in [PRODUCTION_CHECKLIST](PRODUCTION_CHECKLIST.md) §3; keep `LOGIN_DEFAULT_METHOD=email` until it is live. |
| Object storage | **Wired.** `MEDIA_STORAGE=bucket` speaks S3, and `ops/deploy/docker-compose.production.yml` runs MinIO beside the app with both buckets created by an init step. The `local` filesystem adapter remains the DEFAULT, so an unconfigured deploy still writes to instance disk. | On the default, finops artifacts and player photos persist on the instance disk rather than durable object storage. | Set `MEDIA_STORAGE=bucket` and the four `MEDIA_S3_*` values at deploy; `preflight:production` checks them. |
| Payments | Razorpay adapter built + forgery-tested; never run against the live gateway | Gateway collection unavailable; **manual capture (cash/UPI/bank) works fully** and is the beta path. | Founder provisions Razorpay live keys + webhook secret; one live staging transaction. |
| Email | **Implemented** (this row was two milestones stale). There is an HTTP mailer (`EMAIL_PROVIDER`, Resend on `mail.desiauction.in`), email sign-in and sign-up, address verification, demo-request and booking mail, the finops delivery channel, and a provider callback route that ingests bounces and complaints. | None as a capability gap. The provider ACCOUNT is still founder-held: with no `EMAIL_API_KEY` the mailer stays "unconfigured", which is the safe state and means nothing is sent. | Founder sets `EMAIL_API_KEY`; see [EMAIL_SETUP](EMAIL_SETUP.md). DMARC is still `p=none` — see PRODUCTION_CHECKLIST §3. |
| WhatsApp | **Implemented** (Meta Cloud API, direct): sign-in codes (`WhatsAppCloudOtpSender`), utility templates, and the callback route `/api/webhooks/whatsapp`. Not the production sign-in channel today. | None as code. The Meta account, number, token and template approval are founder-held. | [WHATSAPP_SETUP](../messaging/WHATSAPP_SETUP.md); PRODUCTION_CHECKLIST §3. |
| Error tracking | Sentry wired (guarded); DSNs not set locally | Missing DSN is a silent no-op — errors are not captured until set. | Founder sets `SENTRY_DSN` in web + engine. |
| Metrics/alerting | **Provisioned** on the self-hosted host: Loki + Grafana alert rules (`ops/platform/observability/grafana-alerting.yml`) delivered to one webhook. | An alert reaches a phone only if `ALERT_WEBHOOK_URL` works; an outside uptime check is still founder-held. | [ALERTS](ALERTS.md); PRODUCTION_CHECKLIST §4. |

## Platform boundaries (by design, for beta)

- **Financial-operations governance is not in beta (founder decision D3,
  2026-09-04).** Receipts and invoices work: declare a profile, open a numbering
  series, issue documents, and the follower auto-issues receipts for captured
  payments. What does NOT ship is the governance lifecycle above them — opening
  a fiscal period, daily attestation, exceptions, and the year-end seal.
  Concretely: no surface calls `openPeriod`, so `runDailyOps` returns early on
  every runner tick and no day is attested; `viewer.canClose` is computed and
  rendered nowhere. The code is present and tested — this is a scoping decision,
  not a gap to be discovered. It ships once a real organizer has a real
  financial year to close. Audit PA-1 found this as an unreachable lifecycle
  (§24); it is now a stated boundary.


- **Sign-in code lock-out is reduced, not removed** (audit 2026-12 SEC-04).
  The five-codes-an-hour cap counts per contact AND network address, so a
  stranger on one address no longer blocks the owner elsewhere. But a stranger
  on the owner's own network (venue Wi-Fi) still shares that address's five,
  three or more addresses together can reach the per-contact ceiling (15 an
  hour), and 25 wrong guesses in an hour pause that contact's sign-in. Remedy:
  a platform admin's **/admin/people → Clear sign-in code limit**, or mobile
  data for a capped network ([AUCTION_NIGHT](AUCTION_NIGHT.md)).
- **Free tier caps**: 4 teams / 40 players per tournament (paid tiers publish at GA).
- **Single host**: self-hosted Postgres 17 and the apps on one VPS (`ops/deploy/docker-compose.production.yml`), backups off the box in S3 Mumbai. No multi-region failover.
- **No self-serve platform-admin grant**: `platform.admin` is seeded by script only (`seed:admin`); there is no UI to issue it. Intentional (PX-9).
- **Competition settings**: lifecycle control lives on the Overview page; there is no separate Settings/branding tab (PX-1 §7.3 — backend for competition edit is frozen).
- **Legal documents are beta drafts**: structure is final; wording is under legal review (each page says so, with a version). Ratify before GA.
- **Help screenshots**: articles are text-complete; per-step screenshots are content debt pending the built shell (PX-1 §13).

## Scale watch (measure before acting — not blockers at beta scale)

- Web DB pool `max: 10`; the admin health page fans out one snapshot set per
  finance-declared org in parallel. Fine at beta scale; size against the staging
  perf run.
- **The daily-ops schedule fan-out is O(finance-declared orgs), by design.**
  `runSchedulesOnce` walks `listOrgIds()` and enqueues one job per org per
  slot, one round trip each. That is the IP-6 design, not an oversight: every
  org's schedule must fire, so the tenant list IS the work list (ADR-3; the
  freeze ledger, `IP-6_FREEZE.md` §10 A-1, left this loop alone on purpose
  when it converted the two discovery scans that were NOT). Firing a slot
  twice took **12.8 s against 74 finops profiles** on a developer's long-lived
  database, on a runner whose slots are hours apart, and every fire is
  idempotent through its derived dedupe key. If paying orgs ever reach the
  hundreds, the change is a freeze amendment in the A-1 style (one batched
  `insert … on conflict do nothing` per slot, re-proven on the IP-6 corpus),
  not a redesign.
- **Production perf certification not yet run** on production hardware. Local
  baselines (PVP-1 §4) pass all budgets but do not substitute.

## Verification gaps requiring the deploy target

- **Real cross-browser**: Chromium is green across the full e2e suite. WebKit
  went green on 2026-09-10 (below), **but WebKit has not passed a nightly run
  since at least 20 Oct 2026** (audit 2026-12, OPS-08): do not count Safari as
  verified until a nightly passes again. History, as recorded at the time: `playwright.config.ts`
  declares `chromium` and, behind `E2E_WEBKIT=1`, `webkit`; the nightly runs
  both. The first WebKit run found **zero product defects** in 101 specs: five
  harness races Chromium had been winning by luck, one Apple keyboard default,
  one Chromium-only WebAuthn API. All fixed or scoped at source.

  **Firefox is green too** (104 passed on its first run; the one failure was a
  test that spoofed a second device as "Firefox on Windows" — what Playwright's
  own Firefox calls itself — so it could not tell the revoked row from the one
  it was sitting on).

  ~~**BUT NEITHER RUNS IN THE NIGHTLY**~~ — **BOTH ARE BACK IN THE NIGHTLY**
  (2026-09-24). They were pulled on 2026-09-10 because two full three-engine
  runs failed differently each time, all in the live-auction path. Traced one
  by one it was five races with causes, not flakiness: three product defects
  (the engine's restart load race, the cockpit's "Needs resolution" list lagging
  the socket, the money consoles' filters waiting on a navigation the server
  ignored) and two harness ones (a whole-engine `/admin/reset` hitting another
  worker's auction, and a `goto` out of the cockpit racing its own refresh).
  `nightly-verify.yml` records each and the repeat-run evidence.

  Still open: **Edge**, and
  **real Safari/Edge WebAuthn**, which needs the founder's devices at staging
  because `passkeys.spec.ts` drives a Chrome DevTools Protocol virtual
  authenticator that has no cross-engine equivalent.
- **Real provider latencies** (SMS delivery time, S3 upload/download, live
  webhook round-trip): measured only against the live accounts.
