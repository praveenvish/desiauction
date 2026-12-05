import { messageOutbox, newId, people, type Db } from "@desiauction/db";
import { eq, inArray, sql } from "drizzle-orm";
import { after } from "next/server";

import { verifiedEmailOf } from "../auth/email-change";
import { db as appDb } from "../db";
import { isNotificationKind, type NotificationKind } from "./catalogue";
import { notificationGate, type GateDecision, type GateInput } from "./gate";
import { platformVerdict } from "./platform-switches";
import { languageFor, templateResolver, type TemplateResolver } from "./provider-templates";
import { applyWhatsAppNudge, hasWhatsAppNudge } from "./email-layout";
import type { NotificationMail } from "./notification-email";
import { createPlayerSmsSender, SmsSendError, type PlayerSmsSender } from "./sms";
import { renderTemplate, SMS_TEMPLATES, type TemplateKey } from "./templates";
import { textFallback, type WhatsAppBlock } from "./text-route";
import {
  createWhatsAppSender,
  whatsappOptedIn,
  whatsappParams,
  WhatsAppSendError,
  META_MISSING_TRANSLATION,
  WHATSAPP_TEMPLATES,
  type PersonalWhatsAppSender,
  type WhatsAppConsent,
} from "./whatsapp";
import { deliverMail, transactionalMailer, type TransactionalMailer } from "./transactional-mail";
import { unsubscribeHeaders } from "./unsubscribe";
import { eligibleTossReminder, tossRequestId } from "../scoring/toss-reminder-state";
import { eligibleMatchNotice, matchNoticeAddress } from "../scoring/result-notice-state";
import {
  confirmationNoticeAddress,
  eligibleConfirmationNotice,
} from "../scoring/confirmation-notice-state";
import { auditLog } from "@desiauction/db";
import { and } from "drizzle-orm";

/**
 * THE PERSONAL-MESSAGE QUEUE (0079).
 *
 * A moment worth telling somebody about — a sale, an appointment, a squad —
 * is rendered once and WRITTEN here, then delivered by a drain. Two reasons:
 *
 *   · A finished auction tells ninety players and every owner. Ninety provider
 *     calls on the request that closed the auction would hold the conductor's
 *     screen for half a minute, and whatever a restart interrupted would be
 *     gone. Written first, nothing is lost; drained after, nothing waits.
 *   · At most once. `dedupe_key` names the moment (this person, this sale), so
 *     a retried completion or a second "Announce" press is a no-op, not a
 *     second email.
 *
 * The ADDRESS and the CONSENT are decided at send time, not at write time: a
 * person who verifies an email, or switches "Auction updates" off, between the
 * moment and the drain gets what they asked for. No verified email is not a
 * failure — it is `suppressed`, and the in-app inbox (written by the caller)
 * still carries the moment.
 *
 * SMS rides the same queue (0080): one DLT-registered line for the big
 * moments, because most players sign up by phone and never verify an email.
 * The row carries the template and its slots — what the gateway is given — and
 * the number and consent are decided at send time like an email's.
 *
 * WHATSAPP FIRST (2026-09-23). SMS is deferred; a text row goes on WhatsApp to
 * a person who opted in, by SMS where a gateway exists, and otherwise nowhere —
 * `suppressed` as `no_text_channel`, the email row beside it unaffected
 * (text-route.ts has every branch).
 */

/**
 * A mail to queue: the moment, and words that came from the template registry
 * (`NotificationMail` — nothing else can construct one, so a queued subject
 * cannot have been written anywhere but notification-email.ts). Rendered in the
 * person's language when it is queued.
 */
export interface QueuedMail extends NotificationMail {
  readonly personId: string;
  readonly orgId: string | null;
  /** What happened — its catalogue entry (`auction.sold`, `team.appointed`, …). */
  readonly kind: NotificationKind;
  /**
   * Not sent before this moment (the drain's `next_attempt_at`). For a notice
   * that should settle first — a time an organizer may still be correcting.
   */
  readonly notBefore?: Date;
  /** One per person per moment; a repeat is ignored. */
  readonly dedupeKey: string;
}

/** One line of SMS on a registered template (templates.ts). */
export interface QueuedSms {
  readonly personId: string;
  readonly orgId: string | null;
  readonly kind: NotificationKind;
  /** Its own key, apart from the email's: `sms:` + the moment. */
  readonly dedupeKey: string;
  readonly templateKey: TemplateKey;
  readonly slots: Readonly<Record<string, string>>;
  /** The picture WhatsApp shows with it (0081) — the player card on a sale. */
  readonly mediaUrl?: string | null;
}

/**
 * Queue texts; returns the dedupe keys that were NEW. A text whose slots do not
 * render against its template is dropped here — never queued to fail later —
 * and the caller's email and inbox line still carry the moment.
 */
export async function enqueueSms(texts: readonly QueuedSms[], db: Db = appDb): Promise<string[]> {
  const rows = texts.flatMap((text) => {
    const rendered = renderTemplate(SMS_TEMPLATES[text.templateKey], text.slots);
    if (!rendered.ok) {
      return [];
    }
    return [
      {
        id: newId(),
        personId: text.personId,
        orgId: text.orgId,
        kind: text.kind,
        channel: "sms" as const,
        dedupeKey: text.dedupeKey,
        subject: "",
        bodyText: rendered.body,
        bodyHtml: "",
        templateKey: text.templateKey,
        slots: rendered.slots,
        mediaUrl: text.mediaUrl ?? null,
      },
    ];
  });
  if (rows.length === 0) {
    return [];
  }
  const inserted = await db
    .insert(messageOutbox)
    .values(rows)
    .onConflictDoNothing({ target: messageOutbox.dedupeKey })
    .returning({ dedupeKey: messageOutbox.dedupeKey });
  return inserted.map((row) => row.dedupeKey);
}
/** C36's award channel has no registered SMS shape and must never fall back to SMS. */
export async function enqueueWhatsApp(
  texts: readonly {
    personId: string;
    orgId: string;
    kind: "match.award";
    dedupeKey: string;
    slots: Readonly<{ competition: string }>;
  }[],
  db: Db = appDb,
): Promise<string[]> {
  const rows = texts.map((text) => {
    if (!text.slots.competition.trim()) throw new Error("Award competition is required");
    return {
      id: newId(),
      personId: text.personId,
      orgId: text.orgId,
      kind: text.kind,
      channel: "whatsapp" as const,
      dedupeKey: `whatsapp:${text.dedupeKey}`,
      subject: "",
      bodyText: "",
      bodyHtml: "",
      templateKey: "match.award",
      slots: text.slots,
    };
  });
  if (!rows.length) return [];
  const inserted = await db
    .insert(messageOutbox)
    .values(rows)
    .onConflictDoNothing({ target: messageOutbox.dedupeKey })
    .returning({ dedupeKey: messageOutbox.dedupeKey });
  return inserted.map((row) => row.dedupeKey);
}

/**
 * Queue mails; returns the dedupe keys that were NEW. A repeated moment is not
 * in the list — which is how a caller knows whom it has not told before.
 */
export async function enqueueMail(mails: readonly QueuedMail[], db: Db = appDb): Promise<string[]> {
  if (mails.length === 0) {
    return [];
  }
  const inserted = await db
    .insert(messageOutbox)
    .values(
      mails.map((mail) => ({
        id: newId(),
        personId: mail.personId,
        orgId: mail.orgId,
        kind: mail.kind,
        channel: "email" as const,
        dedupeKey: mail.dedupeKey,
        subject: mail.subject,
        bodyText: mail.text,
        bodyHtml: mail.html ?? "",
        ...(mail.notBefore === undefined ? {} : { nextAttemptAt: mail.notBefore }),
      })),
    )
    .onConflictDoNothing({ target: messageOutbox.dedupeKey })
    .returning({ dedupeKey: messageOutbox.dedupeKey });
  return inserted.map((row) => row.dedupeKey);
}

/**
 * A newer version of a notice replaces the one still waiting: every PENDING
 * row whose key starts with `prefix` is settled as suppressed, "superseded".
 * Anything already sent stays sent — a correction goes out as its own mail,
 * nothing sent is ever unsent. Returns how many were withdrawn.
 */
export async function supersedePending(prefix: string, db: Db = appDb): Promise<number> {
  const withdrawn = await db.execute<{ id: string } & Record<string, unknown>>(sql`
    update ${messageOutbox}
    set status = 'suppressed', last_error = 'superseded by a newer notice'
    where status = 'pending' and dedupe_key like ${`${prefix.replace(/[\\%_]/g, "\\$&")}%`}
    returning id
  `);
  return withdrawn.length;
}

/**
 * What became of these rows — for a caller that queued a moment and drained it
 * at once, and wants to record the outcome (competition/registration-notify.ts).
 */
export async function outboxOutcomes(
  dedupeKeys: readonly string[],
  db: Db = appDb,
): Promise<{ dedupeKey: string; channel: string; status: string; lastError: string | null }[]> {
  if (dedupeKeys.length === 0) {
    return [];
  }
  return db
    .select({
      dedupeKey: messageOutbox.dedupeKey,
      channel: messageOutbox.channel,
      status: messageOutbox.status,
      lastError: messageOutbox.lastError,
    })
    .from(messageOutbox)
    .where(inArray(messageOutbox.dedupeKey, [...dedupeKeys]));
}

/**
 * Deliver what was just queued, after the response. Best effort by design:
 * outside a request (a test, a script) there is no `after`, and the scheduled
 * drain (`/api/jobs/messages`) picks the rows up instead.
 */
export function kickDrain(): void {
  try {
    after(async () => {
      await drainOutbox().catch(() => undefined);
    });
  } catch {
    // Not in a request scope — the scheduled drain will deliver.
  }
}

const MAX_ATTEMPTS = 5;
/**
 * A claimed row is invisible to other drains for this long — and every provider
 * call is cut off at PROVIDER_TIMEOUT_MS (ten seconds), so one send can never
 * outlive the lease it was made under. That ratio is the at-most-once rule.
 */
const LEASE_MS = 5 * 60 * 1000;
/** Retries back off 2, 4, 8, 16 minutes — and never further than this. */
const MAX_BACKOFF_MS = 30 * 60 * 1000;
/**
 * How soon a row the breaker turned away is looked at again. Roughly the
 * breakers' own cooldown (a minute): sooner is pointless, later just delays
 * the backlog once the provider recovers.
 */
const BREAKER_RETRY_MS = 2 * 60 * 1000;

function backoffMs(attempts: number): number {
  return Math.min(2 ** attempts * 60 * 1000, MAX_BACKOFF_MS);
}

export interface DrainResult {
  readonly sent: number;
  readonly suppressed: number;
  readonly failed: number;
  readonly retrying: number;
  /** Rows this drain claimed but another drain took over before it got to them. */
  readonly skipped: number;
}

/** What the claim hands back: the row, and the lease it was taken under. */
type ClaimedRow = {
  id: string;
  person_id: string;
  org_id: string | null;
  kind: string;
  dedupe_key: string;
  channel: "email" | "sms" | "whatsapp";
  subject: string;
  body_text: string;
  body_html: string;
  template_key: string | null;
  slots: Record<string, string> | null;
  media_url: string | null;
  attempts: number;
  /** `next_attempt_at` as epoch microseconds, as text — the claim token. */
  lease: string;
};

/** `next_attempt_at` to the microsecond: exact, so it can be compared for equality. */
const LEASE_TOKEN = sql`(extract(epoch from next_attempt_at) * 1000000)::bigint::text`;

/**
 * Is this row still OURS? Asked immediately before each send, and it renews
 * the lease while it asks.
 *
 * `FOR UPDATE SKIP LOCKED` stops two drains claiming a row AT THE SAME TIME. It
 * says nothing about a drain that claimed fifty rows and is still working
 * through them when their five minutes run out: the next drain claims the
 * stragglers, and without this both would send them. The claim moved
 * `next_attempt_at` and `attempts`; a re-claim moves them again. So "the row
 * still carries the lease I took" is a compare-and-set that exactly one drain
 * can win — the loser skips the row, the winner sends it.
 */
async function stillOurs(db: Db, row: ClaimedRow): Promise<boolean> {
  const renewed = await db.execute<{ lease: string }>(sql`
    update ${messageOutbox}
    set next_attempt_at = now() + ${`${String(LEASE_MS)} milliseconds`}::interval
    where ${messageOutbox.id} = ${row.id}
      and status = 'pending'
      and attempts = ${row.attempts}
      and ${LEASE_TOKEN} = ${row.lease}
    returning ${LEASE_TOKEN} as lease
  `);
  const [fresh] = renewed;
  if (fresh === undefined) {
    return false;
  }
  row.lease = fresh.lease;
  return true;
}

/**
 * The send gate, asked INSIDE the club's own boundary.
 *
 * The gate reads `org_messaging_settings` — a club's "don't send" switch —
 * and that table is FORCE ROW LEVEL SECURITY, visible only where `app.org_id`
 * names its club. The drain works across every org on the bare app pool, so in
 * production the read saw no row, and "no row" means "enabled": a club that
 * switched auction mail off kept sending it. Locally the database owner
 * bypasses RLS and the switch worked, which is why no test noticed.
 *
 * So a row that belongs to a club has its consent read in a short transaction
 * scoped to that club, exactly as `withTenantDb` would set it up — and only the
 * reads: the provider call stays outside, so no connection is held across it.
 *
 * WHICH SWITCH STOPS A ROW is the catalogue's answer now, not a prefix test on
 * the kind: `scopeOf` here used to send everything that was not `registration.*` to
 * "auction", which would have filed the next kind anybody queued under the
 * wrong switch. A kind the catalogue does not know is refused, never guessed.
 */
/** What the consent gate reads of a row: whose, which club's, which moment. */
type GateRow = Pick<ClaimedRow, "kind" | "person_id" | "org_id">;

function mayDeliver(
  db: Db,
  row: GateRow,
  input: { contact: string; channel: GateInput["channel"] },
): Promise<GateDecision> {
  if (!isNotificationKind(row.kind)) {
    return Promise.resolve({ send: false, reason: "kind_not_catalogued" });
  }
  const gate: GateInput = {
    kind: row.kind,
    channel: input.channel,
    recipient: { personId: row.person_id, contact: input.contact },
  };
  const orgId = row.org_id;
  if (orgId === null) {
    return notificationGate(db, gate);
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.person_id', ${row.person_id}, true)`);
    await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
    return notificationGate(tx, { ...gate, orgId });
  });
}

/**
 * A provider's breaker turned the send away without trying it. That is not an
 * attempt — nothing reached the provider — so the claim's increment goes back
 * and the row waits out the cooldown. Counting it was how an outage longer
 * than the back-off ladder (half an hour) failed every queued message for good.
 */
async function waitOutBreaker(db: Db, row: ClaimedRow, now: Date, reason: string): Promise<void> {
  await db
    .update(messageOutbox)
    .set({
      lastError: reason,
      nextAttemptAt: new Date(now.getTime() + BREAKER_RETRY_MS),
      attempts: sql`greatest(${messageOutbox.attempts} - 1, 0)`,
    })
    .where(eq(messageOutbox.id, row.id));
}

/**
 * Claim due rows, then send each. The claim pushes `next_attempt_at` a lease
 * ahead inside one statement (`FOR UPDATE SKIP LOCKED`), so two drains running
 * at once never pick the same row; `stillOurs` re-checks the claim before each
 * send, so a drain that outlived its lease never sends a row another drain has
 * since taken — the at-most-once rule holds under concurrency AND slowness.
 */
export async function drainOutbox(
  options: {
    db?: Db;
    mailer?: TransactionalMailer;
    /**
     * Omitted: the platform's SMS gateway — which is null where there is none
     * (sms.ts), and then a text that cannot go on WhatsApp has no channel.
     */
    sms?: PlayerSmsSender | null;
    /** Omitted: the platform's (null when WhatsApp is not set up). */
    whatsapp?: PersonalWhatsAppSender | null;
    /**
     * The approved template name for a key — injected by tests. Omitted: the
     * admin mapping, else the env var (provider-templates.ts).
     */
    whatsappTemplate?: (key: string) => string | undefined;
    now?: Date;
    limit?: number;
    /** Only these people's rows — a test's own, in a shared database. */
    personIds?: readonly string[];
    /**
     * Only these rows: a caller delivering what it just queued, now, so it can
     * read back what became of each (competition/registration-notify.ts).
     */
    dedupeKeys?: readonly string[];
  } = {},
): Promise<DrainResult> {
  const db = options.db ?? appDb;
  const onlyPersons =
    options.personIds === undefined
      ? sql``
      : sql`and person_id in (${sql.join(
          options.personIds.map((id) => sql`${id}`),
          sql`, `,
        )})`;
  const onlyKeys =
    options.dedupeKeys === undefined
      ? sql``
      : options.dedupeKeys.length === 0
        ? sql`and false`
        : sql`and dedupe_key in (${sql.join(
            options.dedupeKeys.map((key) => sql`${key}`),
            sql`, `,
          )})`;
  const mailer = options.mailer ?? transactionalMailer();
  const limit = options.limit ?? 50;
  const claimed = await db.execute<ClaimedRow>(sql`
    update ${messageOutbox}
    set next_attempt_at = now() + ${`${String(LEASE_MS)} milliseconds`}::interval,
        attempts = ${messageOutbox.attempts} + 1
    where ${messageOutbox.id} in (
      select id from ${messageOutbox}
      where status = 'pending' and next_attempt_at <= now() ${onlyPersons} ${onlyKeys}
      order by next_attempt_at
      limit ${limit}
      for update skip locked
    )
    returning id, person_id, org_id, kind, dedupe_key, channel, subject, body_text, body_html,
              template_key, slots, media_url, attempts, ${LEASE_TOKEN} as lease
  `);

  let sent = 0;
  let suppressed = 0;
  let failed = 0;
  let retrying = 0;
  let skipped = 0;
  // Built on the first text row, once: `undefined` is "not asked yet", null is
  // "asked, and there is no SMS".
  let sms: PlayerSmsSender | null | undefined = options.sms;
  // Which approved template each kind goes out under — the admin's mapping,
  // else the env var — read once per drain, and only when a text is due.
  const resolver: TemplateResolver | null = claimed.some(
    (row) => row.channel === "sms" || row.channel === "whatsapp",
  )
    ? await templateResolver(db)
    : null;
  const injected = options.whatsappTemplate;
  const whatsapp: TextChannels["whatsapp"] = {
    sender: options.whatsapp === undefined ? createWhatsAppSender() : options.whatsapp,
    templateName: injected ?? ((key) => resolver?.whatsappName(key)),
    templateLanguages:
      injected === undefined ? (key) => resolver?.whatsappLanguages(key) ?? null : () => null,
  };
  for (const row of claimed) {
    if (!(await stillOurs(db, row))) {
      skipped += 1;
      continue;
    }
    if (row.kind === "match.confirm_request") {
      try {
        const address = confirmationNoticeAddress(row.dedupe_key);
        const orgId = row.org_id;
        const now = options.now ?? new Date();
        const eligible =
          address &&
          address.personId === row.person_id &&
          orgId &&
          (await db.transaction(async (tx) => {
            await tx.execute(
              sql`select set_config('app.person_id', ${row.person_id}, true), set_config('app.org_id', ${orgId}, true)`,
            );
            const [receipt] = await tx
              .select({ at: auditLog.at })
              .from(auditLog)
              .where(
                and(
                  eq(auditLog.scopeType, "person"),
                  eq(auditLog.scopeId, row.person_id),
                  eq(auditLog.subject, row.dedupe_key.replace(/^email:/, "")),
                ),
              );
            return (
              receipt &&
              now.getTime() < receipt.at.getTime() + 7 * 24 * 3600000 &&
              (await eligibleConfirmationNotice(tx, address, now))
            );
          }));
        if (!eligible) {
          await settle(db, row.id, "suppressed", "confirmation unavailable");
          suppressed++;
          continue;
        }
      } catch {
        await db
          .update(messageOutbox)
          .set({
            lastError: "confirmation eligibility lookup failed",
            nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts)),
          })
          .where(eq(messageOutbox.id, row.id));
        retrying++;
        continue;
      }
    }
    if (row.kind === "match.result" || row.kind === "match.award") {
      try {
        const address = matchNoticeAddress(row.dedupe_key);
        const orgId = row.org_id;
        const eligible =
          address &&
          orgId &&
          address.kind === row.kind &&
          address.personId === row.person_id &&
          (await db.transaction(async (tx) => {
            await tx.execute(
              sql`select set_config('app.person_id', ${row.person_id}, true), set_config('app.org_id', ${orgId}, true)`,
            );
            return eligibleMatchNotice(tx, orgId, address);
          }));
        if (!eligible) {
          await settle(db, row.id, "suppressed", "match notice unavailable");
          suppressed++;
          continue;
        }
      } catch {
        await db
          .update(messageOutbox)
          .set({
            lastError: "match notice eligibility lookup failed",
            nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts)),
          })
          .where(eq(messageOutbox.id, row.id));
        retrying++;
        continue;
      }
    }
    if (row.channel === "sms" || row.channel === "whatsapp") {
      if (sms === undefined) sms = createPlayerSmsSender(db, resolver?.smsId);
      const result = await sendText(db, row, { sms, whatsapp }, options.now ?? new Date());
      if (result === "sent") sent += 1;
      else if (result === "suppressed") suppressed += 1;
      else if (result === "failed") failed += 1;
      else if (result === "retrying") retrying += 1;
      continue;
    }
    if (row.kind === "match.toss_reminder") {
      try {
        const requestId = tossRequestId(row.dedupe_key);
        const orgId = row.org_id;
        const eligible =
          requestId !== null &&
          orgId !== null &&
          (await db.transaction(async (tx) => {
            await tx.execute(
              sql`select set_config('app.person_id', ${row.person_id}, true), set_config('app.org_id', ${orgId}, true)`,
            );
            return (
              (await eligibleTossReminder(tx, requestId, row.person_id, orgId, "email")) !== null
            );
          }));
        if (!eligible) {
          await settle(db, row.id, "suppressed", "reminder unavailable");
          suppressed += 1;
          continue;
        }
      } catch {
        await db
          .update(messageOutbox)
          .set({
            lastError: "reminder eligibility lookup failed",
            nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts)),
          })
          .where(eq(messageOutbox.id, row.id));
        retrying += 1;
        continue;
      }
    }
    const email = await verifiedEmailOf(db, row.person_id);
    if (email === null) {
      await settle(db, row.id, "suppressed", "no verified email");
      suppressed += 1;
      continue;
    }
    const decision = await mayDeliver(db, row, { contact: email, channel: "email" });
    if (!decision.send) {
      await settle(db, row.id, "suppressed", decision.reason);
      suppressed += 1;
      continue;
    }
    /*
     * The WhatsApp nudge, decided now: a personal moment's mail (the layout
     * left a mark for it) carries "Get these on WhatsApp" for a person who has
     * not turned it on — and only where WhatsApp is actually set up, because
     * a switch that turns on nothing is not an offer worth making.
     */
    const nudge =
      whatsapp.sender !== null &&
      hasWhatsAppNudge(row.body_html) &&
      !(await whatsappOptedIn(db, row.person_id)).optedIn;
    const body = applyWhatsAppNudge({ text: row.body_text, html: row.body_html }, nudge);
    // A mail the reader can switch off carries the one-click unsubscribe
    // (unsubscribe.ts). Every queued kind today is one of those.
    const headers = isNotificationKind(row.kind)
      ? unsubscribeHeaders(row.kind, row.person_id)
      : undefined;
    const { outcome, providerMessageId } = await deliverMail(mailer, {
      to: email,
      subject: row.subject,
      text: body.text,
      html: body.html,
      ...(headers === undefined ? {} : { headers }),
    });
    if (outcome === "sent") {
      await db
        .update(messageOutbox)
        .set({
          status: "sent",
          sentAt: new Date(),
          lastError: null,
          // What a bounce or delivery callback will be matched on.
          providerMessageId,
        })
        .where(eq(messageOutbox.id, row.id));
      sent += 1;
    } else if (outcome === "unconfigured") {
      // No provider yet: nothing will ever send it, so it is not "failing".
      await settle(db, row.id, "suppressed", "email provider not configured");
      suppressed += 1;
    } else if (outcome === "breaker-open") {
      await waitOutBreaker(db, row, new Date(), outcome);
      retrying += 1;
    } else if (row.attempts >= MAX_ATTEMPTS) {
      await settle(db, row.id, "failed", outcome);
      failed += 1;
    } else {
      // A timed-out send lands here too and is retried: an email provider that
      // did not answer in ten seconds almost never went on to deliver, and a
      // lost sale notice is the worse error than a rare duplicate one.
      await db
        .update(messageOutbox)
        .set({
          lastError: outcome,
          nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts)),
        })
        .where(eq(messageOutbox.id, row.id));
      retrying += 1;
    }
  }
  return { sent, suppressed, failed, retrying, skipped };
}

type TextResult = "sent" | "suppressed" | "failed" | "retrying" | "deferred";

/**
 * NOBODY IS WOKEN BY A TEXT. An auction that ends at 11:40 pm must not buzz
 * ninety phones at midnight: an SMS due between 10 pm and 8 am IST waits for
 * 8 am. Transactional messages are exempt from TRAI's hours, and the email and
 * inbox line go at once — this is manners, not compliance. Deferral is only
 * possible because the queue exists (consent.ts named the missing scheduler).
 */
const QUIET_FROM_HOUR = 22;
const QUIET_UNTIL_HOUR = 8;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** When a text due at `now` may go: `now`, or the next 8 am IST. */
export function textWindowOpensAt(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const hour = ist.getUTCHours();
  if (hour >= QUIET_UNTIL_HOUR && hour < QUIET_FROM_HOUR) {
    return now;
  }
  const opens = new Date(ist);
  opens.setUTCHours(QUIET_UNTIL_HOUR, 0, 0, 0);
  if (hour >= QUIET_FROM_HOUR) {
    opens.setUTCDate(opens.getUTCDate() + 1);
  }
  return new Date(opens.getTime() - IST_OFFSET_MS);
}

interface TextChannels {
  /** Null: no SMS gateway — see text-route.ts for what a text does then. */
  readonly sms: PlayerSmsSender | null;
  readonly whatsapp: {
    readonly sender: PersonalWhatsAppSender | null;
    readonly templateName: (key: string) => string | undefined;
    /** The versions the mapped name is approved in; null when unknown. */
    readonly templateLanguages: (key: string) => readonly ("en" | "hi")[] | null;
  };
}

/** A text's route up to the send: refused, WhatsApp, or WhatsApp not possible (and why). */
export type TextGate =
  | { readonly kind: "suppressed"; readonly reason: string }
  | { readonly kind: "whatsapp"; readonly name: string; readonly consent: WhatsAppConsent }
  | { readonly kind: "blocked"; readonly block: WhatsAppBlock };

/**
 * THE TEXT'S DECISION BEFORE ANYTHING IS SENT — the one function the drain and
 * the organizer's toast both ask (PROD-06), so the toast cannot promise a
 * channel the queue will not use.
 *
 * Asked once for the TEXT, before the app is chosen: WhatsApp and SMS are one
 * row at the suppression, person and club layers (catalogue `rowChannelOf`),
 * because "stop texting me about auctions" means both apps. THE PLATFORM'S
 * SWITCHES are per app, though (/admin/notifications): the text is asked for as
 * WhatsApp while the admin lets this kind out on WhatsApp, and as SMS otherwise
 * — so it is refused outright only when BOTH apps are switched off, and an SMS
 * fallback asks for SMS again.
 *
 * WHATSAPP, for a person who opted in: only when their latest answer is yes AND
 * Meta has approved this template (its name is configured) AND the account is
 * set up. Anything else is a `block` for text-route.ts to settle.
 */
export async function textGate(
  db: Db,
  row: GateRow,
  input: {
    readonly phone: string;
    readonly templateKey: string;
    readonly whatsappOnly: boolean;
    readonly whatsapp: TextChannels["whatsapp"];
    /** A consent read already made for many people at once; omitted, read here. */
    readonly consentOf?: (personId: string) => Promise<WhatsAppConsent>;
  },
): Promise<TextGate> {
  const whatsappVerdict = await platformVerdict(db, row.kind, "whatsapp");
  const decision = await mayDeliver(db, row, {
    contact: input.phone,
    channel: input.whatsappOnly || whatsappVerdict.enabled ? "whatsapp" : "sms",
  });
  if (!decision.send) {
    return { kind: "suppressed", reason: decision.reason };
  }
  if (!whatsappVerdict.enabled) {
    return { kind: "blocked", block: { kind: "platform_off", reason: whatsappVerdict.reason } };
  }
  if (input.whatsapp.sender === null) {
    return { kind: "blocked", block: { kind: "unconfigured" } };
  }
  const name = input.whatsapp.templateName(input.templateKey);
  if (name === undefined) {
    return { kind: "blocked", block: { kind: "template_unset" } };
  }
  const consent = await (input.consentOf ?? ((id: string) => whatsappOptedIn(db, id)))(
    row.person_id,
  );
  if (!consent.optedIn) {
    return { kind: "blocked", block: { kind: "not_opted_in" } };
  }
  return { kind: "whatsapp", name, consent };
}

/** The channels a plan reads: whether an SMS gateway exists, and WhatsApp's. */
export interface PlanChannels {
  readonly sms: boolean;
  readonly whatsapp: TextChannels["whatsapp"];
}

/** The platform's channels as a drain would build them, for a plan made outside one. */
export async function planChannels(db: Db = appDb): Promise<PlanChannels> {
  const resolver = await templateResolver(db);
  return {
    sms: createPlayerSmsSender(db, resolver.smsId) !== null,
    whatsapp: {
      sender: createWhatsAppSender(),
      templateName: (key) => resolver.whatsappName(key),
      templateLanguages: (key) => resolver.whatsappLanguages(key) ?? null,
    },
  };
}

/**
 * Which app a text to this person would go by if it were drained now —
 * WhatsApp, SMS, or none — by the drain's own decision (`textGate`, then
 * text-route.ts, then SMS's own switch). Sends nothing. A provider outage or
 * the night's quiet hours can still delay it; neither changes the app.
 */
export async function planText(
  db: Db,
  row: GateRow,
  input: {
    readonly phone: string | null;
    readonly templateKey: string;
    readonly channels: PlanChannels;
    readonly consentOf?: (personId: string) => Promise<WhatsAppConsent>;
  },
): Promise<"whatsapp" | "sms" | null> {
  if (input.phone === null) {
    return null;
  }
  const gate = await textGate(db, row, {
    phone: input.phone,
    templateKey: input.templateKey,
    whatsappOnly: false,
    whatsapp: input.channels.whatsapp,
    ...(input.consentOf === undefined ? {} : { consentOf: input.consentOf }),
  });
  if (gate.kind === "suppressed") {
    return null;
  }
  if (gate.kind === "whatsapp") {
    return "whatsapp";
  }
  const route = textFallback(gate.block, {
    smsAvailable: input.channels.sms,
    attempts: 1,
    maxAttempts: MAX_ATTEMPTS,
  });
  if (route.action !== "sms") {
    return null;
  }
  return (await platformVerdict(db, row.kind, "sms")).enabled ? "sms" : null;
}

/**
 * Whether an email to this person would go if drained now: a verified address,
 * the same consent gate the drain asks, and a configured provider.
 */
export async function planEmail(db: Db, row: GateRow, mailerReady: boolean): Promise<boolean> {
  if (!mailerReady) {
    return false;
  }
  const email = await verifiedEmailOf(db, row.person_id);
  if (email === null) {
    return false;
  }
  return (await mayDeliver(db, row, { contact: email, channel: "email" })).send;
}

async function sendText(
  db: Db,
  row: ClaimedRow,
  channels: TextChannels,
  now: Date,
): Promise<TextResult> {
  const opens = textWindowOpensAt(now);
  if (opens.getTime() > now.getTime()) {
    // Not an attempt: put the claim's increment back and wait for morning.
    await db
      .update(messageOutbox)
      .set({ nextAttemptAt: opens, attempts: sql`${messageOutbox.attempts} - 1` })
      .where(eq(messageOutbox.id, row.id));
    return "deferred";
  }
  const template =
    row.template_key !== null && row.template_key in SMS_TEMPLATES
      ? SMS_TEMPLATES[row.template_key as TemplateKey]
      : null;
  const whatsappOnly = row.channel === "whatsapp";
  const templateKey =
    whatsappOnly && row.kind === "match.award" && row.template_key === "match.award"
      ? ("match.award" as const)
      : template?.key;
  if (!templateKey || row.slots === null || (whatsappOnly && templateKey !== "match.award")) {
    await settle(db, row.id, "failed", `unknown template ${row.template_key ?? "(none)"}`);
    return "failed";
  }
  const [person] = await db
    .select({ phone: people.phone, name: people.name })
    .from(people)
    .where(eq(people.id, row.person_id))
    .limit(1);
  if (person?.phone === null || person?.phone === undefined) {
    await settle(db, row.id, "suppressed", "no phone number");
    return "suppressed";
  }
  const gate = await textGate(db, row, {
    phone: person.phone,
    templateKey,
    whatsappOnly,
    whatsapp: channels.whatsapp,
  });
  if (gate.kind === "suppressed") {
    await settle(db, row.id, "suppressed", gate.reason);
    return "suppressed";
  }
  /*
   * WHATSAPP FIRST, for a person who opted in: the same moment, one ping. Only
   * when their latest answer is yes AND Meta has approved this template (its
   * name is configured) AND the account is set up. The STOP list and the topic
   * switches above have already been honoured: they are about being messaged
   * at all, whichever app it lands in.
   *
   * A WhatsApp that cannot be used is not the end of the moment: text-route.ts
   * decides — SMS in this same pass where a gateway exists (the row keeps the
   * WhatsApp error so the fallback is visible), and where none does, a
   * `no_text_channel` suppression, a wait for the breaker, or a retry.
   *
   * EXCEPT a timeout. A refusal or a dead connection means Meta never had the
   * message; a call that died on our deadline may well have been accepted and
   * be on the phone already. That is not "undeliverable", it is UNKNOWN — and
   * an SMS on top, or a retry, is the same moment twice. The queue's promise is
   * at most once, so the row stops here, failed with the reason spelled out;
   * the in-app inbox line the caller wrote still carries the moment.
   */
  const waTemplate = WHATSAPP_TEMPLATES[templateKey];
  let block: WhatsAppBlock;
  if (gate.kind === "blocked") {
    block = gate.block;
  } else {
    const { consent, name: waName } = gate;
    // Bound here, where they are narrowed: the closure below cannot see that.
    const sender = channels.whatsapp.sender;
    if (sender === null) {
      block = { kind: "unconfigured" };
    } else {
      const phone = person.phone;
      const slots = row.slots;
      try {
        const sendIn = (language: typeof consent.language) =>
          sender.send(phone, {
            name: waName,
            template: waTemplate,
            params: whatsappParams(waTemplate, slots, person.name?.trim() || "there", language),
            imageUrl: row.media_url,
            language,
          });
        // Their language, unless the admin's mapping says the name is not
        // approved in it — then the version it IS approved in, at once.
        const first = languageFor(
          consent.language,
          channels.whatsapp.templateLanguages(templateKey),
        );
        let receipt;
        try {
          receipt = await sendIn(first);
        } catch (error) {
          // A Hindi reader whose template Meta has approved in English but not
          // yet in Hindi: send the English version rather than nothing. Meta
          // refused outright, so nothing went — this is not a duplicate.
          if (
            first !== "en" &&
            error instanceof WhatsAppSendError &&
            error.failure === "refused" &&
            error.metaCode === META_MISSING_TRANSLATION
          ) {
            receipt = await sendIn("en");
          } else {
            throw error;
          }
        }
        // The wamid is what Meta's delivery callbacks name, so it is stored in
        // the same write that marks the row sent: a callback that arrives a
        // moment later always finds its row (/api/webhooks/whatsapp).
        await db
          .update(messageOutbox)
          .set({
            status: "sent",
            channel: "whatsapp",
            sentAt: now,
            lastError: null,
            providerMessageId: receipt.messageId,
            deliveryStatus: "sent",
          })
          .where(eq(messageOutbox.id, row.id));
        return "sent";
      } catch (error) {
        if (error instanceof WhatsAppSendError && error.outcomeUnknown) {
          await settle(
            db,
            row.id,
            "failed",
            `WhatsApp: ${error.message} — delivery unknown, not retried or sent by SMS`,
          );
          return "failed";
        }
        const message = error instanceof Error ? error.message : "send failed";
        const failure = error instanceof WhatsAppSendError ? error.failure : "unavailable";
        block =
          failure === "breaker"
            ? { kind: "breaker_open", error: message }
            : failure === "refused"
              ? { kind: "refused", error: message }
              : { kind: "unavailable", error: message };
      }
    }
  }
  const route = textFallback(block, {
    smsAvailable: !whatsappOnly && channels.sms !== null,
    attempts: row.attempts,
    maxAttempts: MAX_ATTEMPTS,
  });
  if (route.action === "suppress") {
    await settle(db, row.id, "suppressed", route.reason);
    return "suppressed";
  }
  if (route.action === "wait_breaker") {
    await waitOutBreaker(db, row, now, route.reason);
    return "retrying";
  }
  if (route.action === "retry") {
    await db
      .update(messageOutbox)
      .set({
        lastError: route.reason,
        nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts)),
      })
      .where(eq(messageOutbox.id, row.id));
    return "retrying";
  }
  // "sms" is only ever answered when a gateway exists; the check is for the
  // compiler, and settles honestly if that ever stops being true.
  const gateway = channels.sms;
  if (gateway === null || template === null || whatsappOnly) {
    await settle(db, row.id, "suppressed", "no_text_channel: no SMS gateway");
    return "suppressed";
  }
  // The text passed the gate as WhatsApp; SMS is its own switch.
  const smsVerdict = await platformVerdict(db, row.kind, "sms");
  if (!smsVerdict.enabled) {
    await settle(db, row.id, "suppressed", smsVerdict.reason);
    return "suppressed";
  }
  try {
    await gateway.send(person.phone, { template, slots: row.slots, body: row.body_text });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "send failed";
    if (error instanceof SmsSendError && error.breakerOpen) {
      await waitOutBreaker(db, row, now, reason);
      return "retrying";
    }
    // A template with no registered DLT id will never deliver: fail it once,
    // naming the variable, instead of retrying five times into the same wall.
    if ((error instanceof SmsSendError && error.permanent) || row.attempts >= MAX_ATTEMPTS) {
      await settle(db, row.id, "failed", reason);
      return "failed";
    }
    await db
      .update(messageOutbox)
      .set({
        lastError: reason,
        nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts)),
      })
      .where(eq(messageOutbox.id, row.id));
    return "retrying";
  }
  await db
    .update(messageOutbox)
    // A WhatsApp failure that SMS covered stays on the row, so it is seen.
    .set({ status: "sent", sentAt: now, lastError: route.note })
    .where(eq(messageOutbox.id, row.id));
  return "sent";
}

async function settle(
  db: Db,
  id: string,
  status: "suppressed" | "failed",
  reason: string,
): Promise<void> {
  await db.update(messageOutbox).set({ status, lastError: reason }).where(eq(messageOutbox.id, id));
}
