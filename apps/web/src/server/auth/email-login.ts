import { randomInt } from "node:crypto";

import {
  emailVerifications,
  newId,
  people,
  writeSurvivingConstraint,
  type Db,
} from "@desiauction/db";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";

import { codeDigest } from "./code-digest";
import { withSendLock } from "./send-lock";
import { normalizeEmail } from "./email-change";
import { DEFAULT_GLOBAL_PER_HOUR, MAX_PER_HOUR_PER_PHONE, WRONG_GUESSES_PER_HOUR } from "./otp";

/**
 * SIGNING IN WITH A MAILBOX (Phase 1).
 *
 * A second way to prove you are the same person — not a second identity. The
 * session it produces is the SAME session the phone path produces, keyed on
 * `personId`, and authorization never learns which door was used: grants,
 * roles and capabilities key on `personId` and contain no reference to phone or
 * email at all. So this adds an authentication channel and changes nothing
 * about what anybody is allowed to do.
 *
 * WHY IT EXISTS. Indian SMS needs DLT registration with TRAI before a single
 * transactional message can be sent, and that is a queue measured in days.
 * Email needs no such thing. This unblocks organizers and staff now; the phone
 * path is untouched and remains the route for players, whose registrations and
 * rosters key on a phone number.
 *
 * PHASE 2 ADDS SIGN-UP. 0062 made `people.phone` nullable behind a CHECK that
 * an account is anchored by a phone, an email, or both — never neither — and
 * 0063 let a login code exist before its person does. So an address nobody has
 * used now gets a code like any other, and the request that PROVES that code
 * is what creates the account. Nothing exists until the mailbox answers.
 *
 * WHAT PHASE 2 DOES NOT DO IS MERGE. Both credentials stay unique, and the two
 * doors never fold two person rows into one: attaching a phone that already
 * signs somebody else in is REFUSED (`confirmPhoneChange` → `taken`), and so is
 * attaching such an address. Merging is not something this product can do
 * safely — two rows may hold registrations in the same competition, paddles in
 * the same auction, or opposing sides of a settlement, and no automatic rule
 * decides which of those survives. Refusing is the only honest answer, and it
 * leaves the person a support path instead of a silently wrong account.
 *
 * A PLAYER STILL NEEDS A PHONE. Not an authentication rule — an account with no
 * number signs in perfectly well — but a product one, enforced in
 * `submitRegistration`: a season reaches its players by SMS and by nothing
 * else, so entering one we cannot text would approve, auction and sell somebody
 * without ever telling them.
 */

/** Fifteen minutes, matching email verification — mail is slower than SMS. */
const CODE_TTL_MS = 15 * 60 * 1000;
/**
 * Per mailbox AND client address — mirrors the phone path's cap (otp.ts,
 * SEC-04): a stranger asking for somebody's mailbox spends the allowance of
 * their own network address, not the owner's.
 */
const MAX_PER_HOUR = 5;
/**
 * The per-mailbox ceiling shared by every address (otp.ts). Several addresses
 * together can still reach it; the admin clear is the remedy.
 */
const MAX_PER_HOUR_PER_ADDRESS = MAX_PER_HOUR_PER_PHONE;
/** Per IP, so one host cannot enumerate or spray across many addresses. */
const MAX_PER_HOUR_PER_IP = 20;
const MAX_ATTEMPTS = 5;

/**
 * `{ ok: true }` carries NO signal about whether an account exists.
 *
 * The phone path is uniform for the same reason (IP-2 §6) and email needs it
 * more: a mailbox is a far better guess than a phone number, so a login form
 * that answers "no such account" is a membership oracle for anyone with a list
 * of addresses. `sent` says only that the request was accepted.
 */
export type EmailLoginRequest =
  | {
      ok: true;
      sent: true;
      email: string;
      code?: string;
      personId?: string;
      /**
       * Whether this code will CREATE an account rather than open one.
       *
       * Present so the mail can say the right thing — "create your account"
       * reads as an intrusion to somebody who already has one, and "sign in"
       * reads as a mistake to somebody who does not. It travels to the mailbox
       * and NOWHERE ELSE: the server action must never echo it to the browser,
       * because a caller who does not own the address would learn from it
       * exactly what the uniform result above exists to hide.
       */
      isNew?: boolean;
    }
  | { ok: false; reason: "invalid-email" | "hourly-limit" | "busy" };

/**
 * Mint a code for an address — to sign in, or to sign up.
 *
 * Returns `ok` for any well-formed address, and since Phase 2 it mints a code
 * for every one of them: a known VERIFIED address gets a sign-in code carrying
 * its `personId`, an unknown one gets a sign-up code carrying null, and the
 * account is created only when that code comes back proved.
 *
 * The one address that gets NO code is a known but UNVERIFIED one. It cannot
 * sign in (an unverified `people.email` is a string somebody typed, not proof
 * of a mailbox) and it must not sign up either, because creating a second
 * account on an address already sitting on a first one is the merge this
 * product refuses to do. The caller says nothing different about it.
 */
export async function requestEmailLogin(
  db: Db,
  input: {
    email: string;
    requestIp?: string | null;
    globalPerHour?: number;
  },
): Promise<EmailLoginRequest> {
  const email = normalizeEmail(input.email);
  if (email === null) {
    return { ok: false, reason: "invalid-email" };
  }
  const since = new Date(Date.now() - 60 * 60 * 1000);

  // The limits and the row they count are ONE step (send-lock.ts).
  const requestIp =
    input.requestIp !== undefined && input.requestIp !== null && input.requestIp !== ""
      ? input.requestIp
      : null;
  return withSendLock(
    db,
    { subject: email, requestIp },
    async (tx): Promise<EmailLoginRequest> => {
      /*
       * THROTTLE BEFORE LOOKUP, and throttle the unknown addresses too.
       *
       * If only real accounts consumed the budget, the difference between a
       * throttled and an unthrottled response would itself reveal which addresses
       * are real — the enumeration the uniform result above exists to prevent,
       * leaking through timing instead of wording.
       */
      const [{ count }] = (await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(emailVerifications)
        .where(
          and(
            eq(emailVerifications.email, email),
            eq(emailVerifications.purpose, "login"),
            gt(emailVerifications.createdAt, since),
            requestIp === null
              ? isNull(emailVerifications.requestIp)
              : eq(emailVerifications.requestIp, requestIp),
          ),
        )) as [{ count: number }];
      if (count >= MAX_PER_HOUR) {
        return { ok: false, reason: "hourly-limit" };
      }
      const [address] = (await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(emailVerifications)
        .where(
          and(
            eq(emailVerifications.email, email),
            eq(emailVerifications.purpose, "login"),
            gt(emailVerifications.createdAt, since),
          ),
        )) as [{ count: number }];
      if (address.count >= MAX_PER_HOUR_PER_ADDRESS) {
        return { ok: false, reason: "hourly-limit" };
      }
      if (input.requestIp !== undefined && input.requestIp !== null && input.requestIp !== "") {
        const [ip] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(emailVerifications)
          .where(
            and(
              eq(emailVerifications.requestIp, input.requestIp),
              eq(emailVerifications.purpose, "login"),
              gt(emailVerifications.createdAt, since),
            ),
          )) as [{ count: number }];
        if (ip.count >= MAX_PER_HOUR_PER_IP) {
          return { ok: false, reason: "hourly-limit" };
        }
      }

      // PLATFORM-WIDE CEILING, before the lookup like every other throttle here, so
      // it answers identically for real and unknown addresses. See otp.ts.
      const [platform] = (await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(emailVerifications)
        .where(gt(emailVerifications.createdAt, since))) as [{ count: number }];
      if (platform.count >= (input.globalPerHour ?? DEFAULT_GLOBAL_PER_HOUR)) {
        return { ok: false, reason: "busy" };
      }

      /*
       * VERIFIED addresses only. An unverified `people.email` is a string somebody
       * typed; treating it as proof of a mailbox would let anyone who guessed a
       * colleague's address take their account. The unique index on `lower(email)`
       * means at most one person can match.
       */
      const [person] = await tx
        .select({ id: people.id, verifiedAt: people.emailVerifiedAt })
        .from(people)
        .where(eq(people.email, email))
        .limit(1);
      if (person !== undefined && person.verifiedAt === null) {
        // Claimed but unproved — see the doc above. Silent, and indistinguishable
        // from every other outcome.
        return { ok: true, sent: true, email };
      }

      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      await tx.insert(emailVerifications).values({
        id: newId(),
        // Null means "nobody yet" (0063). `verifyEmailLogin` creates the person
        // when the code comes back proved, and not one moment sooner: minting the
        // account here would let anyone manufacture `people` rows from a public
        // form, and would take an address on behalf of somebody who never replies.
        personId: person?.id ?? null,
        email,
        codeHash: codeDigest("email:login", email, code),
        purpose: "login",
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
        ...(input.requestIp !== undefined && input.requestIp !== null
          ? { requestIp: input.requestIp }
          : {}),
      });
      return person === undefined
        ? { ok: true, sent: true, email, code, isNew: true }
        : { ok: true, sent: true, email, code, personId: person.id, isNew: false };
    },
    // Somebody is already minting a code for this mailbox, or from this address,
    // at this instant. The answer the platform gives when it is full.
    () => ({ ok: false, reason: "busy" }),
  );
}

export type EmailLoginResult =
  | { ok: true; personId: string; created: boolean }
  | {
      ok: false;
      reason: "invalid" | "expired" | "locked" | "taken";
      attemptsLeft?: number;
      /** With `locked`: the mailbox's hourly guess budget is spent. */
      exhausted?: boolean;
    };

/**
 * Consume a code and say who it proves — creating that person if this is a
 * sign-up.
 *
 * Deliberately does NOT create the SESSION — `verifyOtp` does not either. The
 * caller owns session minting, so both doors end at exactly the same place and
 * neither can drift into issuing a session the other would not. Creating the
 * PERSON is different: it has to happen in the same breath as consuming the
 * code, or a crash between the two would burn the proof and leave no account.
 */
export async function verifyEmailLogin(
  db: Db,
  input: { email: string; code: string },
): Promise<EmailLoginResult> {
  const email = normalizeEmail(input.email);
  if (email === null) {
    return { ok: false, reason: "invalid" };
  }
  const [candidate] = await db
    .select()
    .from(emailVerifications)
    .where(
      and(
        eq(emailVerifications.email, email),
        // PURPOSE-BOUND, and this is the line that matters. Without it a code
        // mailed to confirm an address change would sign the person in.
        eq(emailVerifications.purpose, "login"),
        isNull(emailVerifications.consumedAt),
      ),
    )
    .orderBy(sql`${emailVerifications.createdAt} desc`)
    .limit(1);
  if (candidate === undefined) {
    return { ok: false, reason: "invalid" };
  }
  if (candidate.expiresAt.getTime() <= Date.now()) {
    return { ok: false, reason: "expired" };
  }
  if (candidate.attempts >= MAX_ATTEMPTS) {
    return { ok: false, reason: "locked" };
  }
  /*
   * RESERVE AN ATTEMPT BEFORE COMPARING, right guess or wrong. The bump is
   * conditional on the row still being under the cap and unconsumed, so a
   * parallel burst gets at most the remaining budget of reservations and the
   * rest are refused without their guess ever being compared. Guarding only the
   * WRONG branch let the right guess in a burst of thousands pass the snapshot
   * read above and consume the code past the cap.
   *
   * The mailbox's hourly guess budget (otp.ts WRONG_GUESSES_PER_HOUR) is
   * checked under the same row lock: the code's row is locked first, so each
   * guess counts the budget only after the one before it committed.
   */
  const reserved = await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: emailVerifications.id })
      .from(emailVerifications)
      .where(
        and(
          eq(emailVerifications.id, candidate.id),
          lt(emailVerifications.attempts, MAX_ATTEMPTS),
          isNull(emailVerifications.consumedAt),
        ),
      )
      .for("update");
    if (held === undefined) {
      return "lost" as const;
    }
    const [{ wrong }] = (await tx
      .select({
        wrong: sql<number>`coalesce(sum(${emailVerifications.attempts} - case when ${emailVerifications.consumedAt} is null then 0 else 1 end), 0)::int`,
      })
      .from(emailVerifications)
      .where(
        and(
          eq(emailVerifications.email, email),
          eq(emailVerifications.purpose, "login"),
          gt(emailVerifications.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
        ),
      )) as [{ wrong: number }];
    if (wrong >= WRONG_GUESSES_PER_HOUR) {
      return "exhausted" as const;
    }
    const [row] = await tx
      .update(emailVerifications)
      .set({ attempts: sql`${emailVerifications.attempts} + 1` })
      .where(eq(emailVerifications.id, candidate.id))
      .returning({ attempts: emailVerifications.attempts });
    return row === undefined ? ("lost" as const) : row;
  });
  if (reserved === "lost") {
    return { ok: false, reason: "locked" };
  }
  if (reserved === "exhausted") {
    return { ok: false, reason: "locked", exhausted: true };
  }
  if (candidate.codeHash !== codeDigest("email:login", email, input.code)) {
    if (reserved.attempts >= MAX_ATTEMPTS) {
      return { ok: false, reason: "locked" };
    }
    return { ok: false, reason: "invalid", attemptsLeft: MAX_ATTEMPTS - reserved.attempts };
  }
  /*
   * Consumed conditionally too: a correct code presented twice concurrently
   * must sign in once. The second update matches no row and is refused.
   */
  const [consumed] = await db
    .update(emailVerifications)
    .set({ consumedAt: new Date() })
    .where(and(eq(emailVerifications.id, candidate.id), isNull(emailVerifications.consumedAt)))
    .returning({ personId: emailVerifications.personId });
  if (consumed === undefined) {
    return { ok: false, reason: "invalid" };
  }
  if (consumed.personId !== null) {
    // The person was bound when the code was MINTED, minutes ago. If the
    // address has since left that account (an email change), the old mailbox
    // must not still open it — re-read, never trust mint time.
    const [holder] = await db
      .select({ email: people.email })
      .from(people)
      .where(eq(people.id, consumed.personId))
      .limit(1);
    if (holder === undefined || holder.email === null || normalizeEmail(holder.email) !== email) {
      return { ok: false, reason: "invalid" };
    }
    return { ok: true, personId: consumed.personId, created: false };
  }

  /*
   * A SIGN-UP CODE, NOW PROVED (0063). The mailbox answered, so the account it
   * asked for gets made.
   *
   * The address is re-read rather than trusted from mint time, because minutes
   * passed: somebody may have signed up on it through the other door, or an
   * existing account may have attached and verified it. Either way that person
   * is who this code proves, and signing them in is right — the code went to
   * their mailbox. What must NOT happen is a second `people` row on the same
   * address, which `people_email_unique` would refuse anyway; this exists so
   * the refusal is a decision rather than a database error.
   */
  const [already] = await db
    .select({ id: people.id, verifiedAt: people.emailVerifiedAt })
    .from(people)
    .where(eq(people.email, email))
    .limit(1);
  if (already !== undefined) {
    // Claimed but never proved, by somebody who is not standing here: this code
    // proves the MAILBOX, not that account. Refused rather than adopted — see
    // the merge note at the top of this file.
    return already.verifiedAt === null
      ? { ok: false, reason: "taken" }
      : { ok: true, personId: already.id, created: false };
  }

  const personId = newId();
  const inserted = await writeSurvivingConstraint(db, (tx) =>
    tx.insert(people).values({
      id: personId,
      // NO PHONE, and this is the whole point of 0062: `people_reachable_check`
      // is satisfied by the verified address alone. They can attach a number
      // later from the account page — and must, before registering as a player.
      phone: null,
      email,
      emailVerifiedAt: new Date(),
    }),
  );
  if (!inserted) {
    // Lost a race with another sign-up on the same address between the read
    // above and this insert. Whoever won holds the account; this code proved
    // the same mailbox, so it opens it rather than failing the person.
    const [winner] = await db
      .select({ id: people.id })
      .from(people)
      .where(eq(people.email, email))
      .limit(1);
    return winner === undefined
      ? { ok: false, reason: "invalid" }
      : { ok: true, personId: winner.id, created: false };
  }
  return { ok: true, personId, created: true };
}
