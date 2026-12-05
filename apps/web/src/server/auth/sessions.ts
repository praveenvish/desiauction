import { createHash, randomBytes } from "node:crypto";

import { newId, people, sessions, type Db } from "@desiauction/db";
import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";

// DB-backed revocable sessions (IP-2_DESIGN D2). The cookie carries the raw
// token; only its SHA-256 is stored. Token rotates at every login (fixation).

/**
 * The session cookie's name as it was — and still is, wherever cookies cannot
 * be Secure (local http, the WebKit rehearsal harness; see `secureCookie` in
 * actions.ts). Also the name read as a FALLBACK in production until every
 * cookie issued under it has expired: the cookie lives 30 days from issue (it
 * is not re-set when a session slides), so the fallback can go in a release
 * after that — GO_LIVE_RUNBOOK "After launch".
 */
export const SESSION_COOKIE = "da_session";

/**
 * `__Host-` (security review, launch Phase 5): the browser then refuses the
 * cookie unless it is Secure, host-only (no Domain) and Path=/ — so a sibling
 * subdomain, or a man in the middle on plain http, cannot plant or overwrite a
 * session (session fixation) under this name. Browsers reject the prefix on a
 * non-Secure cookie outright, hence the plain name wherever `secure` is false.
 */
export function sessionCookieName(secure: boolean): string {
  return secure ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

/** The passkey ceremony's sealed challenge, under the same rule. */
export function challengeCookieName(secure: boolean): string {
  return secure ? "__Host-da_pk_challenge" : "da_pk_challenge";
}

/**
 * "This device has signed in before" — nothing else. No id, no phone, no
 * session material; it survives sign-out on purpose, because that is the whole
 * point: a returning visitor's fastest route is the passkey they already
 * enrolled, and the gate had no way to know to offer it first. Read only by
 * /login, to decide which door leads. It lives beside SESSION_COOKIE rather
 * than in actions.ts, which is a "use server" module and may export nothing but
 * async server actions.
 *
 * Deliberately NOT `__Host-`: it grants nothing, and a planted value can only
 * change which sign-in door /login shows first.
 */
export const RETURNING_COOKIE = "da_returning";
/**
 * A random per-browser id, set the first time a browser asks for a sign-in
 * code, so the code caps count per requester (otp.ts, SEC-04). It grants
 * nothing: a planted or missing value only starts a fresh allowance, and the
 * per-number ceiling bounds those. Stored only as a hash.
 */
export const DEVICE_COOKIE = "da_device";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * The ceiling the sliding window never had.
 *
 * `expiresAt` slides forward on every visit, so a handset opened once a month
 * held a session that was thirty days from expiry FOREVER — a token minted in
 * year one still authenticating in year three, on a phone long since sold,
 * lost, or handed to somebody else. The sliding window answers "is this device
 * still in use"; nothing answered "how long may one authentication stand". This
 * is that second question, measured from `created_at` and immune to renewal:
 * ninety days after a person proved who they were, they prove it again.
 *
 * No migration and no forced sign-out: `created_at` is already on every row, so
 * live sessions simply inherit their real age. Only the ones already older than
 * the ceiling — the ones this exists to end — stop working.
 */
const SESSION_MAX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The oldest `created_at` that may still authenticate. Expressed as a floor in
 * the WHERE rather than a check after the read, so every surface that filters
 * on it — the token lookup AND the device list — refuses the same rows. A
 * session the account page still offered to "sign out" but which no longer
 * opened anything was a lie about state.
 */
function lifetimeFloor(): Date {
  return new Date(Date.now() - SESSION_MAX_LIFETIME_MS);
}

export async function createSession(
  db: Db,
  personId: string,
  userAgent: string | null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    id: newId(),
    personId,
    tokenHash: hashToken(token),
    expiresAt,
    userAgent,
    // A session is only ever made from a proof — a code or a passkey — so it
    // starts stepped up: an admin is not asked again straight after signing in.
    steppedUpAt: new Date(),
  });
  return { token, expiresAt };
}

export interface SessionInfo {
  sessionId: string;
  personId: string;
  /**
   * NULLABLE SINCE 0062. A session belongs to a PERSON, and a person may be
   * anchored by an email instead of a phone. Nothing about authorization reads
   * this — `authz.ts` keys on `personId` alone — so a null here costs a screen
   * a label, never a permission.
   */
  phone: string | null;
  email: string | null;
  name: string | null;
  /** When this session was signed in — the proof-of-presence clock for step-up. */
  signedInAt: Date;
  /** The last proof of presence on THIS session (admin step-up, step-up.ts). */
  steppedUpAt: Date | null;
}

/**
 * STEP-UP: how recently a session must have been signed in to add a way back in.
 *
 * Adding a passkey, moving the phone and changing the email each create a
 * credential that SURVIVES "sign out other devices". Gated on the session
 * alone, a stolen cookie (a shared phone, a café laptop) could plant one and
 * come back after the victim cleaned up. Requiring a sign-in in the last
 * fifteen minutes means the person at the keyboard just proved themselves.
 */
export const STEP_UP_WINDOW_MS = 15 * 60 * 1000;

export function signedInRecently(session: SessionInfo, now: number = Date.now()): boolean {
  return now - session.signedInAt.getTime() <= STEP_UP_WINDOW_MS;
}

export async function getSessionByToken(db: Db, token: string): Promise<SessionInfo | null> {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      personId: sessions.personId,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
      steppedUpAt: sessions.steppedUpAt,
      phone: people.phone,
      email: people.email,
      name: people.name,
    })
    .from(sessions)
    .innerJoin(people, eq(people.id, sessions.personId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        gt(sessions.createdAt, lifetimeFloor()),
        // A SUSPENDED account opens nothing (0103): the cookie stops working on
        // its next request, not when it expires. Checked here, where every
        // request resolves its session, so no surface can forget it.
        isNull(people.suspendedAt),
      ),
    )
    .limit(1);
  if (row === undefined) {
    return null;
  }
  if (Date.now() - row.lastSeenAt.getTime() > SLIDE_AFTER_MS) {
    // The slide may not push past the ceiling. Without the clamp `expiresAt`
    // would keep advertising thirty more days on a session the WHERE above has
    // already stopped honouring, which reads as a bug in whichever surface
    // shows the date.
    const ceiling = row.createdAt.getTime() + SESSION_MAX_LIFETIME_MS;
    const slid = Math.min(Date.now() + SESSION_TTL_MS, ceiling);
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(slid) })
      .where(eq(sessions.id, row.sessionId));
  }
  return {
    sessionId: row.sessionId,
    personId: row.personId,
    phone: row.phone,
    email: row.email,
    name: row.name,
    signedInAt: row.createdAt,
    steppedUpAt: row.steppedUpAt,
  };
}

export async function revokeSession(db: Db, sessionId: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
}

/**
 * Revoke whatever session a raw cookie token names, if it names a live one.
 *
 * Used when a NEW session replaces an old one on the same device (audit
 * PA-1 §25): the cookie was simply overwritten, leaving the previous token
 * valid in the database for up to thirty days. Silent when the token matches
 * nothing — an expired or already-revoked cookie is the normal case, not an
 * error worth surfacing on a sign-in.
 */
export async function revokeSessionByToken(db: Db, token: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)));
}

export interface SessionSummary {
  id: string;
  userAgent: string | null;
  createdAt: Date;
  lastSeenAt: Date;
}

/**
 * Active sessions for the account security surface (M-IP2-2).
 *
 * ORDERED, because this list is read by a human being deciding which row to
 * kill. Without an ORDER BY Postgres returned them in whatever order the heap
 * happened to hold — measured at 142 rows on one real account, all bearing the
 * same user agent, with "This device" 7,252px down the page. Newest-first is
 * the only order in which "sign out anything you don't recognize" is a
 * followable instruction; the caller pins the current device above it.
 */
export async function listSessions(db: Db, personId: string): Promise<SessionSummary[]> {
  return db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.personId, personId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        gt(sessions.createdAt, lifetimeFloor()),
      ),
    )
    .orderBy(desc(sessions.lastSeenAt), desc(sessions.createdAt));
}

/**
 * "Sign out everywhere else" — every live session for this person except the
 * one making the request. Person-scoped by construction: the WHERE names the
 * personId, so this can never reach another account's rows, and the surviving
 * session is named explicitly rather than inferred.
 *
 * Returns how many were killed so the surface can say something true.
 */
export async function revokeOtherSessions(
  db: Db,
  personId: string,
  keepSessionId: string,
): Promise<number> {
  const revoked = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.personId, personId),
        ne(sessions.id, keepSessionId),
        isNull(sessions.revokedAt),
      ),
    )
    .returning({ id: sessions.id });
  return revoked.length;
}

/** The words a suspended account sees at every sign-in door (AC-1.2). */
export const SUSPENDED_MESSAGE =
  "This account is suspended. If you think this is a mistake, write to support@desiauction.in.";

/** Is this account suspended? Every sign-in path asks before it issues a session. */
export async function isSuspended(db: Db, personId: string): Promise<boolean> {
  const [row] = await db
    .select({ suspendedAt: people.suspendedAt })
    .from(people)
    .where(eq(people.id, personId))
    .limit(1);
  return row?.suspendedAt != null;
}
