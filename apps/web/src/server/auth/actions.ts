"use server";

import { createHash, randomBytes } from "node:crypto";

import { normalizePhone } from "@desiauction/core";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { people, withTenantDb } from "@desiauction/db";
import { eq } from "drizzle-orm";

import { env } from "../../env";
import { clientIp } from "../../lib/client-ip";
import { db, dbHandle, systemDb } from "../db";
import { applyPlatformInvites } from "../platform-ops/people";
import { sendAccountAlert } from "../messaging/account-alert";
import { openChallenge, sealChallenge } from "./challenge-cookie";
import { authCodeSecret } from "./auth-secret";
import { logCodeSendFailed, requestOtp, verifyOtp } from "./otp";
import {
  confirmEmailVerification,
  requestEmailVerification,
  type EmailVerificationResult,
} from "./email-change";
import { requestEmailLogin, verifyEmailLogin } from "./email-login";
import { verifiedEmailOf } from "./email-change";
import { maskEmail, notifyEmailChanged, notifyPhoneChangedByEmail } from "./email-changed-notice";
import { MailSendError } from "./email-sender";
import { sendSignInCodeMail } from "../messaging/notify";
import { currentRequestContext, type RequestContext } from "../messaging/request-context";
import { notifyPasskeyChanged } from "./account-notices";
import { confirmPhoneChange, requestPhoneChange } from "./phone-change";
import { createOtpSenderFromEnv, OtpSendError } from "./otp-sender";
import { logger } from "../logger";
import { safeNext } from "./redirect";
import { ensureTermsConsent } from "./terms-consent";
import {
  finishAuthentication,
  finishEnrollment,
  listPasskeys,
  removePasskey,
  renamePasskey,
  startAuthentication,
  startEnrollment,
  type PasskeySummary,
} from "./passkeys";
import {
  countSecurityEvents,
  listSecurityEvents,
  logSecurityEvent,
  markInboxSeen,
  type SecurityEvent,
} from "./security-events";
import {
  DEVICE_COOKIE,
  RETURNING_COOKIE,
  SESSION_COOKIE,
  challengeCookieName,
  sessionCookieName,
  createSession,
  getSessionByToken,
  listSessions,
  revokeOtherSessions,
  signedInRecently,
  revokeSession,
  revokeSessionByToken,
  isSuspended,
  SUSPENDED_MESSAGE,
  type SessionSummary,
} from "./sessions";
import { describeUserAgent } from "./user-agent";
import { cache } from "react";
import { homeIntentFromNext } from "../../lib/start-intent";

/**
 * SECURE, EXCEPT ON THE REHEARSAL SERVER — which is not a server that serves people.
 *
 * `secure: true` is right and stays right: in production every cookie here rides
 * HTTPS only. But the e2e harness runs a PRODUCTION BUILD over plain
 * `http://localhost:3050`, and the two engines disagree about that. Chromium
 * special-cases localhost as a trustworthy origin and sends Secure cookies over
 * it anyway; WEBKIT DOES NOT, and follows the spec. So on Safari the whole
 * suite could reach the OTP screen, verify, land on /onboarding — and then lose
 * the session on the very next request, because the browser had accepted a
 * cookie it would never send back.
 *
 * That made four fifths of the suite unrunnable on WebKit and looked exactly
 * like a broken login. It is neither a product bug nor a WebKit bug.
 *
 * `ALLOW_INSECURE_LOCAL_PRODUCTION` is the existing name for precisely this
 * situation and is fail-closed: `preflight-production.mjs` REFUSES to certify
 * any environment that carries it ("the environment is not a production
 * environment yet, whatever else it gets right"), `env.ts` prints a boot banner
 * saying the process must never serve real people, and `server/db.ts` already
 * branches on it. Reading it here adds no new escape hatch — it reuses the one
 * the product already treats as disqualifying.
 */
const secureCookie = env.NODE_ENV === "production" && !env.ALLOW_INSECURE_LOCAL_PRODUCTION;

/** `__Host-` names in production (sessions.ts); the plain names where cookies can't be Secure. */
const SESSION_NAME = sessionCookieName(secureCookie);
const CHALLENGE_COOKIE = challengeCookieName(secureCookie);

/**
 * The token this browser presents: the current name first, then the name
 * sessions were issued under before the `__Host-` rename — so the rename signs
 * nobody out. Identical names where cookies are not Secure.
 */
function presentedToken(store: Awaited<ReturnType<typeof cookies>>): string | undefined {
  return store.get(SESSION_NAME)?.value ?? store.get(SESSION_COOKIE)?.value;
}

/**
 * Expire a cookie with the attributes it was SET with. A plain `delete()`
 * emits no `Secure`, and a browser ignores any `__Host-` header without it —
 * so sign-out would have left the session cookie standing.
 */
function expireCookie(store: Awaited<ReturnType<typeof cookies>>, name: string): void {
  store.set(name, "", {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    maxAge: 0,
    path: "/",
  });
}

/** Forget the session under both names. */
function clearSessionCookies(store: Awaited<ReturnType<typeof cookies>>): void {
  expireCookie(store, SESSION_NAME);
  if (SESSION_NAME !== SESSION_COOKIE) {
    expireCookie(store, SESSION_COOKIE);
  }
}

/**
 * The key the challenge cookie is sealed with. Derived, domain-separated, from a
 * secret production already requires to be strong (preflight refuses the dev
 * default), so sealing adds no new variable an operator can forget to set.
 */
const CHALLENGE_KEY = `passkey-challenge-key:${authCodeSecret(env)}`;

async function setChallenge(challenge: string): Promise<void> {
  (await cookies()).set(CHALLENGE_COOKIE, sealChallenge(CHALLENGE_KEY, challenge), {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    maxAge: 300,
    path: "/",
  });
}

async function takeChallenge(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(CHALLENGE_COOKIE)?.value ?? null;
  expireCookie(store, CHALLENGE_COOKIE);
  return value === null ? null : openChallenge(CHALLENGE_KEY, value);
}

async function requestIp(): Promise<string | null> {
  // PRR P2/F32: trust only the forwarded-for hop our own infrastructure added,
  // never the spoofable leftmost entry a client controls.
  return clientIp(await headers(), env.TRUSTED_PROXY_COUNT);
}

/**
 * The browser asking for a code, for the per-requester cap (otp.ts, SEC-04):
 * a hash of the `da_device` cookie, minted here on a browser's first request.
 * A browser that keeps no cookies gets a fresh id each time, which only ever
 * gives it a fresh allowance of its own; the per-address and per-number caps
 * still bound what it can make the platform send.
 */
async function requestDevice(): Promise<string> {
  const store = await cookies();
  let device = store.get(DEVICE_COOKIE)?.value;
  if (device === undefined || !/^[A-Za-z0-9_-]{16,64}$/.test(device)) {
    device = randomBytes(18).toString("base64url");
    store.set(DEVICE_COOKIE, device, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 365,
      path: "/",
    });
  }
  return createHash("sha256").update(device).digest("hex").slice(0, 32);
}

async function issueSessionCookie(personId: string): Promise<void> {
  const agent = (await headers()).get("user-agent");
  const store = await cookies();
  /*
   * THE SESSION THIS ONE REPLACES DIES WITH IT (audit PA-1 §25).
   *
   * Signing in again on a device minted a new session row and simply
   * overwrote the cookie — so the previous token stayed valid in the database
   * for up to thirty days, reachable by anyone who had captured it. Signing in
   * again is the one thing a worried person does before asking for help, and
   * it was doing nothing for them.
   *
   * Revoked BEFORE the new cookie is set, so a failure here cannot leave the
   * browser holding a session that was meant to be replaced.
   */
  const replaced = presentedToken(store);
  if (replaced !== undefined && replaced !== "") {
    await revokeSessionByToken(db, replaced);
  }
  const session = await createSession(db, personId, agent);
  // A platform role a superadmin invited this phone or email to (AC-1.2)
  // attaches now that the contact is proven. Never allowed to fail a sign-in.
  try {
    await applyPlatformInvites(db, systemDb, personId);
  } catch (error) {
    logger().error({ err: error }, "platform_invites.apply_failed");
  }
  // A sign-in moves this browser onto the current name for good.
  clearSessionCookies(store);
  store.set(SESSION_NAME, session.token, {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    expires: session.expiresAt,
    path: "/",
  });
  store.set(RETURNING_COOKIE, "1", {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
}

// Server actions = the internal RPC surface (C-14, IP-2_DESIGN D7).
// PX-3: the sender is selected by validated env — DevInboxSender in dev,
// the MSG91 adapter in production. Auth logic never changed (the ED-1 port).
const sender = createOtpSenderFromEnv(env, db);

export interface AuthFormState {
  step: "phone" | "code";
  phone: string;
  next?: string;
  error?: string;
  /**
   * The code in hand is burned (five wrong guesses). The only way forward is a
   * fresh code, so the form stops offering another guess and points at Resend.
   * Without this the page said "try again" about the one thing that could never
   * work again, while the correct code sat in the user's SMS app.
   */
  locked?: boolean;
  /**
   * This failure is not the user's to fix (the hourly ceiling). The form renders
   * a door to /support beside the message instead of leaving a dead end.
   */
  supportLink?: boolean;
}

function formString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

export async function requestOtpAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const phone = formString(formData, "phone");
  // EMAIL-ONLY SIGN-IN (OTP_PROVIDER=none): no code can be sent to a phone, so
  // say so plainly instead of minting a code nobody receives. The login page
  // does not open this door in that mode; this answers a stale link or a bot.
  if (env.OTP_PROVIDER === "none") {
    return {
      step: "phone",
      phone,
      ...(_previous.next !== undefined ? { next: _previous.next } : {}),
      error: "Sign-in by phone isn't available yet. Use your email address instead.",
    };
  }
  let result: Awaited<ReturnType<typeof requestOtp>>;
  try {
    result = await requestOtp(
      db,
      sender,
      phone,
      await requestIp(),
      "login",
      env.OTP_GLOBAL_HOURLY_CAP,
      undefined,
      await requestDevice(),
    );
  } catch (error) {
    // PX-3: provider failure (or open breaker) is an honest, retryable state —
    // never a crash screen on the front door.
    if (error instanceof OtpSendError) {
      // PRR P1-6: an SMS/provider outage on the login front door used to be
      // completely silent — the user saw a retry message and no one else saw
      // anything. Capture it so a sustained outage pages someone.
      const Sentry = await import("@sentry/nextjs");
      Sentry.captureException(error, { tags: { area: "otp-send" } });
      return {
        step: "phone",
        phone,
        ...(_previous.next !== undefined ? { next: _previous.next } : {}),
        error: "We couldn't send the code right now. Wait a minute and try again.",
      };
    }
    throw error;
  }
  const carriedNext = _previous.next !== undefined ? { next: _previous.next } : {};
  const normalized = normalizePhone(phone);
  if (!result.ok) {
    if (result.reason === "cooldown") {
      // THE COOLDOWN BELONGS ON THE CODE STEP. A cooldown means a live code was
      // sent to this handset in the last 30 seconds — the user is holding it.
      // Returning them to phone entry gave them the one screen with no field to
      // type it into, which is how a refresh (or an app-switch to read the SMS,
      // which is the mandatory middle step on a phone) turned into a dead end.
      // The resend path has always done this correctly; this is the same
      // behaviour on the fresh-request path, not a new one.
      return {
        step: "code",
        phone: normalized.ok ? normalized.phone : phone,
        ...carriedNext,
        error: "Code already sent — wait 30 seconds before requesting again.",
      };
    }
    if (result.reason === "busy") {
      return {
        step: "phone",
        phone,
        ...carriedNext,
        error: "We're sending a lot of codes right now. Try again in a few minutes.",
      };
    }
    if (result.reason === "hourly-limit") {
      return {
        step: "phone",
        phone,
        ...carriedNext,
        error:
          "Too many codes for this number. Try again in an hour, or contact support if you're locked out.",
        supportLink: true,
      };
    }
    // Blank and malformed are different mistakes and deserve different
    // sentences: one is "you haven't answered yet", the other is "what you
    // typed cannot be a number", and only the second needs the rule spelled out.
    return {
      step: "phone",
      phone,
      ...carriedNext,
      error:
        phone.trim() === ""
          ? "Enter your mobile number."
          : "That doesn't look like an Indian mobile number — 10 digits starting 6–9.",
    };
  }
  return {
    step: "code",
    phone: normalized.ok ? normalized.phone : phone,
    ...carriedNext,
  };
}

export async function verifyOtpAction(
  previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const code = formString(formData, "code");
  const result = await verifyOtp(db, previous.phone, code);
  if (!result.ok) {
    // Three different failures used to share one sentence — "That code didn't
    // work. Try again." — and only ONE of them was fixed by trying again. The
    // other two (expired, burned) sent the user back into a loop that could
    // never succeed. `next` now survives the failure too; losing it meant a
    // mistyped digit silently forgot where the person was headed.
    const base = {
      step: "code" as const,
      phone: previous.phone,
      ...(previous.next !== undefined ? { next: previous.next } : {}),
    };
    if (result.reason === "locked") {
      return {
        ...base,
        error: "Too many attempts on this code. Tap 'Resend code' to get a new one.",
        locked: true,
      };
    }
    if (result.reason === "expired") {
      return { ...base, error: "That code has expired. Tap 'Resend code' for a fresh one." };
    }
    return {
      ...base,
      error:
        result.attemptsLeft === undefined
          ? "That code isn't right. Check the latest SMS, or resend."
          : `That code isn't right. ${String(result.attemptsLeft)} ${
              result.attemptsLeft === 1 ? "attempt" : "attempts"
            } left.`,
    };
  }
  if (await isSuspended(db, result.personId)) {
    await logSecurityEvent(result.personId, "auth.login.refused_suspended");
    return {
      step: "phone",
      phone: previous.phone,
      ...(previous.next !== undefined ? { next: previous.next } : {}),
      error: SUSPENDED_MESSAGE,
    };
  }
  await logSecurityEvent(result.personId, "auth.login.otp");
  // PI-1 P2: the login form carries the terms/privacy notice; this records the
  // acceptance once per person per notice version. The same try/catch
  // discipline as registration's consent evidence — a recording hiccup must
  // never fail a login that already happened.
  try {
    await ensureTermsConsent(db, result.personId);
  } catch (error) {
    const Sentry = await import("@sentry/nextjs");
    Sentry.captureException(error, { tags: { area: "terms-consent" } });
  }
  await issueSessionCookie(result.personId);
  const target = safeNext(previous.next);
  // A brand-new (nameless) account used to be verified, sent to /home, and
  // bounced from there to /onboarding — two round trips to reach the one screen
  // it was always going to. Only the DEFAULT destination is re-pointed: a token
  // flow (`/join/...`, `/owner-join/...`) still lands exactly where it was
  // going, because onboarding must never hijack an invite.
  if (result.name === null || result.name.trim() === "") {
    if (target === "/home") {
      redirect("/onboarding");
    }
    // "Create your tournament" rides through onboarding: the name gate in the
    // /home layout cannot see a query string, and would drop it.
    const homeIntent = homeIntentFromNext(target);
    if (homeIntent !== null) {
      redirect(`/onboarding?next=${encodeURIComponent(homeIntent)}`);
    }
  }
  redirect(target);
}

// --- Email sign-in (Phase 1) ------------------------------------------------
//
// The SECOND DOOR to the same person, added because Indian SMS needs DLT
// registration with TRAI and email does not. Everything after verification is
// the phone path's sequence, called in the same order for the same reasons —
// security event, terms consent, session cookie, onboarding redirect. Two doors
// that end anywhere different is how one of them becomes the weaker one.

export interface EmailAuthFormState {
  step: "email" | "code";
  email: string;
  next?: string;
  error?: string;
  notice?: string;
}

export async function requestEmailLoginAction(
  _previous: EmailAuthFormState,
  formData: FormData,
): Promise<EmailAuthFormState> {
  const email = formString(formData, "email");
  const next = formString(formData, "next");
  const base: EmailAuthFormState = { step: "email", email, ...(next !== "" ? { next } : {}) };
  // `exactOptionalPropertyTypes` is on: spreading a state whose `error` is
  // `string | undefined` is not the same as omitting the key, so every return
  // below sets `error` explicitly rather than carrying an absent one through.
  const result = await requestEmailLogin(db, {
    email,
    requestIp: await requestIp(),
    requestDevice: await requestDevice(),
    globalPerHour: env.OTP_GLOBAL_HOURLY_CAP,
  });
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      "invalid-email": "Enter the email address on your account.",
      "hourly-limit": "Too many codes for that address. Try again in an hour.",
      busy: "We're sending a lot of codes right now. Try again in a few minutes.",
    };
    return { ...base, error: message[result.reason] };
  }
  /*
   * ADVANCES TO THE CODE STEP WHETHER OR NOT AN ACCOUNT EXISTS, and mails one
   * only when it does. A form that stayed put for unknown addresses would be a
   * membership oracle for anybody with a list of them — the reason
   * `requestEmailLogin` returns no signal either.
   */
  if (result.code !== undefined) {
    try {
      // `isNew` decides the WORDING and travels no further — see its doc on
      // `EmailLoginRequest`. The state returned below is identical either way.
      // Through the gate, which answers yes for a code (catalogue: login,
      // locked) — asked so every send is visible from one place.
      await sendSignInCodeMail(
        db,
        result.email,
        result.code,
        result.isNew === true ? "signup" : "login",
        undefined,
        await currentRequestContext(),
      );
    } catch (error) {
      if (error instanceof MailSendError) {
        // OPS-03: the sign-in front door, so the paging line, not a warning.
        logCodeSendFailed(`email:${env.EMAIL_PROVIDER}`, error);
        return { ...base, error: "We couldn't send that email right now. Try again shortly." };
      }
      throw error;
    }
  }
  return { ...base, step: "code", email: result.email };
}

export async function verifyEmailLoginAction(
  previous: EmailAuthFormState,
  formData: FormData,
): Promise<EmailAuthFormState> {
  const code = formString(formData, "code");
  const result = await verifyEmailLogin(db, { email: previous.email, code });
  if (!result.ok) {
    if (result.reason === "expired") {
      return { ...previous, error: "That code has expired. Ask for a fresh one." };
    }
    if (result.reason === "locked") {
      return { ...previous, error: "Too many wrong codes. Ask for a fresh one." };
    }
    if (result.reason === "taken") {
      /*
       * The address is already on an account that never proved it. This code
       * proves the MAILBOX, not that account, and adopting it would hand over
       * somebody else's row to whoever typed the address into it. Says what is
       * true and where to go — the other door still works.
       */
      return {
        ...previous,
        error:
          "That address is already on an account. Sign in with the mobile number on it, then confirm the address from your account page.",
      };
    }
    return {
      ...previous,
      error:
        result.attemptsLeft === undefined
          ? "That code didn't match."
          : `That code didn't match. ${String(result.attemptsLeft)} ${
              result.attemptsLeft === 1 ? "attempt" : "attempts"
            } left.`,
    };
  }
  if (await isSuspended(db, result.personId)) {
    await logSecurityEvent(result.personId, "auth.login.refused_suspended");
    return { ...previous, error: SUSPENDED_MESSAGE };
  }
  await logSecurityEvent(
    result.personId,
    result.created ? "auth.signup.email" : "auth.login.email",
  );
  // Same try/catch discipline as the phone path: a consent-recording hiccup
  // must never fail a login that already happened.
  try {
    await ensureTermsConsent(db, result.personId);
  } catch (error) {
    const Sentry = await import("@sentry/nextjs");
    Sentry.captureException(error, { tags: { area: "terms-consent" } });
  }
  await issueSessionCookie(result.personId);
  const target = safeNext(previous.next);
  const [person] = await db
    .select({ name: people.name })
    .from(people)
    .where(eq(people.id, result.personId))
    .limit(1);
  // The nameless-account redirect the phone path makes, for the same reason:
  // /home would only bounce them to /onboarding anyway.
  if (person?.name === null || person?.name.trim() === "") {
    if (target === "/home") {
      redirect("/onboarding");
    }
    const homeIntent = homeIntentFromNext(target);
    if (homeIntent !== null) {
      redirect(`/onboarding?next=${encodeURIComponent(homeIntent)}`);
    }
  }
  redirect(target);
}

/** Step-up refusal (sessions.ts STEP_UP_WINDOW_MS): one sentence for every credential change. */
const SIGN_IN_AGAIN =
  "For your security, sign in again before making this change — it has been a while since you last did.";

// --- Passkeys (M-IP2-2) -----------------------------------------------------

export async function startPasskeyEnrollmentAction(): Promise<PublicKeyCredentialCreationOptionsJSON | null> {
  const session = await currentSession();
  // Step-up: a passkey outlives "sign out other devices" (sessions.ts).
  if (session === null || !signedInRecently(session)) {
    return null;
  }
  const options = await startEnrollment(db, session.personId);
  await setChallenge(options.challenge);
  return options;
}

export async function finishPasskeyEnrollmentAction(
  response: RegistrationResponseJSON,
  deviceName: string,
): Promise<ActionResult> {
  const session = await currentSession();
  const challenge = await takeChallenge();
  if (session === null) {
    return { ok: false, error: SESSION_LAPSED };
  }
  if (!signedInRecently(session)) {
    return { ok: false, error: SIGN_IN_AGAIN };
  }
  if (challenge === null) {
    return {
      ok: false,
      error: "That enrollment took too long. Tap Add passkey and try again.",
    };
  }
  const named = deviceName.trim().replace(/\s+/g, " ");
  if (named === "") {
    // A blank name silently became "Passkey". Two devices both called "Passkey"
    // defeat the entire point of the list they appear in.
    return { ok: false, error: "Name this device first — you'll need to tell them apart." };
  }
  try {
    const result = await finishEnrollment(db, session.personId, challenge, response, named);
    if (result.ok) {
      // Warn the account's email (PR14): a passkey signs in with no code, so
      // one added from a stolen session is a key the thief keeps.
      const context = await currentRequestContext();
      after(() =>
        notifyPasskeyChanged(db, {
          personId: session.personId,
          change: "added",
          passkeyName: named.slice(0, 60),
          context,
        }).then(() => undefined),
      );
    }
    return result.ok ? { ok: true } : { ok: false, error: "That passkey couldn't be verified." };
  } catch {
    return { ok: false, error: "We couldn't save that passkey. Try again." };
  }
}

export async function startPasskeyLoginAction(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const options = await startAuthentication();
  await setChallenge(options.challenge);
  return options;
}

/**
 * `target` is where to go next, decided HERE with the same `safeNext` the code
 * paths redirect through — the passkey button used to push /home whatever the
 * page had been asked to continue to, so "sign in to continue where you were
 * headed" was false for exactly the fastest way in.
 */
export async function finishPasskeyLoginAction(
  response: AuthenticationResponseJSON,
  next?: string,
): Promise<{ ok: false } | { ok: true; target: string }> {
  const challenge = await takeChallenge();
  if (challenge === null) {
    return { ok: false };
  }
  let result: { ok: true; personId: string } | { ok: false };
  try {
    result = await finishAuthentication(db, challenge, response);
  } catch {
    return { ok: false };
  }
  if (!result.ok) {
    return { ok: false };
  }
  if (await isSuspended(db, result.personId)) {
    await logSecurityEvent(result.personId, "auth.login.refused_suspended");
    return { ok: false };
  }
  await issueSessionCookie(result.personId);
  return { ok: true, target: safeNext(next) };
}

/**
 * Every destructive action on this surface returns a RESULT.
 *
 * These three used to return `Promise<void>`. A failure was therefore not
 * merely unreported — it was unrepresentable: the caller did `.then(refresh)`
 * and a lapsed session, a row that had already gone, or a database error all
 * looked exactly like success. Removing your only passwordless credential is
 * not an operation that may fail silently.
 */
export interface ActionResult {
  ok: boolean;
  /** A sentence for a human. Present only when `ok` is false. */
  error?: string;
}

const SESSION_LAPSED = "Your session has expired. Sign in again to make this change.";

export async function renamePasskeyAction(passkeyId: string, name: string): Promise<ActionResult> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false, error: SESSION_LAPSED };
  }
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (trimmed === "") {
    return { ok: false, error: "Give this device a name." };
  }
  if (trimmed.length > 60) {
    return { ok: false, error: "That's a bit long — 60 characters or fewer." };
  }
  try {
    await renamePasskey(db, session.personId, passkeyId, trimmed);
  } catch {
    return { ok: false, error: "We couldn't rename that passkey. Try again." };
  }
  return { ok: true };
}

export async function removePasskeyAction(passkeyId: string): Promise<ActionResult> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false, error: SESSION_LAPSED };
  }
  // Step-up, like enrolling one. Removing the owner's passkey is how a stolen
  // session takes away the one credential it does not hold — the recovery
  // step-up PA-1R 5.1 leans on — so it is a credential change like any other.
  if (!signedInRecently(session)) {
    return { ok: false, error: SIGN_IN_AGAIN };
  }
  let removed: string | null;
  try {
    removed = await removePasskey(db, session.personId, passkeyId);
  } catch {
    return { ok: false, error: "We couldn't remove that passkey. Try again." };
  }
  if (removed !== null) {
    const context = await currentRequestContext();
    const passkeyName = removed;
    after(() =>
      notifyPasskeyChanged(db, {
        personId: session.personId,
        change: "removed",
        passkeyName,
        context,
      }).then(() => undefined),
    );
  }
  return { ok: true };
}

// --- Account security surface ------------------------------------------------

export interface SessionView extends SessionSummary {
  current: boolean;
  /** "Chrome on macOS" — see `describeUserAgent`. Null when unparseable. */
  device: string | null;
}

export interface AccountSecurity {
  passkeys: PasskeySummary[];
  sessions: SessionView[];
  events: SecurityEvent[];
  /** How many events exist in total, so the panel can admit what it hides. */
  eventsTotal: number;
}

/**
 * How many security events the account panel loads. Ten was the old hard cap
 * and it could not show a passkey removal from last week, because ten sign-ins
 * had happened since. Fifty is loaded and the panel paginates locally; the
 * total is carried alongside so nothing is silently truncated.
 */
const ACCOUNT_EVENT_WINDOW = 50;

export async function accountSecurity(): Promise<AccountSecurity | null> {
  const session = await currentSession();
  if (session === null) {
    return null;
  }
  const [passkeys, sessionList, events, eventsTotal] = await Promise.all([
    listPasskeys(db, session.personId),
    listSessions(db, session.personId),
    listSecurityEvents(session.personId, ACCOUNT_EVENT_WINDOW),
    countSecurityEvents(session.personId),
  ]);
  // `listSessions` returns newest-first; this device is pinned above that,
  // wherever it happens to fall by last-seen. The one row a person needs to
  // recognise before revoking anything must not require scrolling to find.
  const viewed: SessionView[] = sessionList.map((entry) => ({
    ...entry,
    current: entry.id === session.sessionId,
    device: describeUserAgent(entry.userAgent),
  }));
  return {
    passkeys,
    sessions: [...viewed.filter((entry) => entry.current), ...viewed.filter((e) => !e.current)],
    events,
    eventsTotal,
  };
}

export async function revokeSessionAction(sessionId: string): Promise<ActionResult> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false, error: SESSION_LAPSED };
  }
  // Ownership is proved against the caller's OWN session list, never against
  // the id they sent — a tampered id belonging to another account simply is
  // not in this set. Verified by security.regression: the victim's session
  // stays live.
  const owned = await listSessions(db, session.personId);
  if (!owned.some((entry) => entry.id === sessionId)) {
    return { ok: false, error: "That device is no longer signed in." };
  }
  try {
    await revokeSession(db, sessionId);
  } catch {
    return { ok: false, error: "We couldn't sign that device out. Try again." };
  }
  await logSecurityEvent(session.personId, "auth.session.revoked");
  return { ok: true };
}

/**
 * The one control that makes a long session list actionable. A person who
 * cannot tell 141 identical rows apart can still say "keep this device, drop
 * everything else" — which is the answer they actually want when they suspect
 * something is wrong.
 */
export async function revokeOtherSessionsAction(): Promise<ActionResult & { revoked?: number }> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false, error: SESSION_LAPSED };
  }
  let revoked: number;
  try {
    revoked = await revokeOtherSessions(db, session.personId, session.sessionId);
  } catch {
    return { ok: false, error: "We couldn't sign the other devices out. Try again." };
  }
  if (revoked > 0) {
    await logSecurityEvent(session.personId, "auth.session.revoked");
  }
  return { ok: true, revoked };
}

export async function logoutAction(): Promise<void> {
  const store = await cookies();
  const token = presentedToken(store);
  if (token !== undefined) {
    const session = await getSessionByToken(db, token);
    if (session !== null) {
      await revokeSession(db, session.sessionId);
      // PI-1 audit-gap closure: a sign-out is a security fact the person can
      // check against — "I signed out at the café" belongs on their ledger.
      await logSecurityEvent(session.personId, "auth.logout");
    }
  }
  clearSessionCookies(store);
  redirect("/login");
}

/**
 * Sign out and come BACK to where you were.
 *
 * The invitation landings need this: an invite link is a bearer token, and the
 * person opening it on a shared handset is quite often signed in as somebody
 * else. "Not you? Sign out" has to return them to the same link afterwards,
 * which plain `logoutAction` (always /login) cannot do.
 *
 * `next` is not trusted: only a same-origin absolute path is honoured, and the
 * backslash form is rejected too — `\\evil.com` is a protocol-relative URL to
 * every browser (the open-redirect PX-11 closed).
 */
export async function logoutToAction(next: string): Promise<void> {
  const safe = safeNext(next);
  const store = await cookies();
  const token = presentedToken(store);
  if (token !== undefined) {
    const session = await getSessionByToken(db, token);
    if (session !== null) {
      await revokeSession(db, session.sessionId);
      await logSecurityEvent(session.personId, "auth.logout");
    }
  }
  clearSessionCookies(store);
  redirect(safe);
}

/**
 * The session, read ONCE per request. The root layout, every gate it fans out
 * to, and the page itself each ask; uncached, that was six or more session
 * lookups (each able to write a slide) before a page rendered anything.
 * Internal because this module is `"use server"`: `cache()` returns a plain
 * function, and every export here must be async.
 */
const currentSessionOnce = cache(async () => {
  const token = presentedToken(await cookies());
  if (token === undefined) {
    return null;
  }
  return getSessionByToken(db, token);
});

export async function currentSession() {
  return currentSessionOnce();
}

// --- Profile (PX-3) -----------------------------------------------------------
// The one authorized identity write (PX-1 01 §7.2): sets the EXISTING
// people.name column inside the person's tenant boundary. No new identity model.

export interface ProfileFormState {
  error?: string;
  saved?: boolean;
  /** What was typed, echoed back so a rejected submit does not wipe the field. */
  name?: string;
  /**
   * This save SET the name for the first time rather than changing one. The
   * toast said "Name updated" to people who had never had a name — the same
   * error the ledger used to make (see `profile.name.set`).
   */
  firstTime?: boolean;
}

/**
 * Serves two forms: the onboarding gate and /account's profile panel. They
 * differ in exactly one way — onboarding has somewhere to go afterwards — so the
 * onboarding form declares itself with a hidden `onboarding=1` and the action
 * finishes the journey server-side. /account keeps its `{ saved: true }` toast.
 */
export async function updateProfileAction(
  _previous: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const fromOnboarding = formString(formData, "onboarding") === "1";
  const session = await currentSession();
  if (session === null) {
    // Send them back to the form they were actually filling in. The old target
    // was always /account — for someone whose session lapsed halfway through
    // onboarding that is a page they had never opened, and (nameless) not the
    // step they owe the product. `/home` remains the only invented default
    // (PX-1 01 §5); this is the page the person was on, not a new landing.
    const resume = `/onboarding?next=${encodeURIComponent(safeNext(formString(formData, "next")))}`;
    redirect(fromOnboarding ? `/login?next=${encodeURIComponent(resume)}` : "/login?next=/account");
  }
  const raw = formString(formData, "name");
  const name = raw.trim().replace(/\s+/g, " ");
  // "Names are 2–60 characters." was the answer to a question the user had not
  // been asked: on a blank submit it read as a rule they had broken.
  if (name === "") {
    return { error: "Enter your name.", name: raw };
  }
  if (name.length < 2) {
    return { error: "That's a bit short — 2 characters or more.", name: raw };
  }
  if (name.length > 60) {
    return { error: "That's a bit long — 60 characters or fewer.", name: raw };
  }
  const isFirstName = session.name === null || session.name.trim() === "";
  await withTenantDb(dbHandle, { personId: session.personId }, (db) =>
    db.update(people).set({ name }).where(eq(people.id, session.personId)),
  );
  await logSecurityEvent(
    session.personId,
    isFirstName ? "profile.name.set" : "profile.name.updated",
  );
  if (fromOnboarding) {
    // The exit used to be a client effect: render the saved state, run an
    // effect, then router.push("/home") — measured at ~1.9s of the user staring
    // at a finished form. The server already knows where this goes.
    //
    // And it now goes BACK to wherever the name gate interrupted, not always
    // /home: an owner who accepted an invitation and was stopped for their name
    // on the way into the auction room belongs in the auction room. The field
    // is user-controlled, so it goes through the PX-11 allowlist, which folds
    // anything unexpected (including absent) to /home.
    redirect(safeNext(formString(formData, "next")));
  }
  return { saved: true, firstTime: isFirstName };
}

/**
 * CHANGING THE MOBILE ON AN ACCOUNT.
 *
 * The product's one credential, and until now a permanent one: `people.phone`
 * was written at first sign-in and no path ever changed it. That made losing a
 * number an unrecoverable lockout, and made a carrier recycling a number an
 * account takeover — see `phone-change.ts` for both, and for what this flow can
 * and cannot fix.
 *
 * Two steps, mirroring sign-in: a code to the NEW number, then confirmation.
 * The session proves the account; the code proves the handset.
 */

export interface PhoneChangeState {
  step: "idle" | "code";
  /** The number being moved to, normalized once the request is accepted. */
  phone?: string;
  error?: string;
  done?: boolean;
}

export async function requestPhoneChangeAction(
  previous: PhoneChangeState,
  formData: FormData,
): Promise<PhoneChangeState> {
  const session = await currentSession();
  if (session === null) {
    redirect("/login?next=/account");
  }
  if (!signedInRecently(session)) {
    return { step: previous.step, error: SIGN_IN_AGAIN };
  }
  const phone = formString(formData, "phone");
  let result: Awaited<ReturnType<typeof requestPhoneChange>>;
  try {
    result = await requestPhoneChange(db, sender, {
      personId: session.personId,
      newPhone: phone,
      requestIp: await requestIp(),
      globalPerHour: env.OTP_GLOBAL_HOURLY_CAP,
    });
  } catch (error) {
    // Same contract as the front door: a melted provider is a retryable state,
    // never a crash screen — and here it is a crash screen on a settings page
    // somebody reached while already worried about their account.
    if (error instanceof OtpSendError) {
      return { step: "idle", error: "We couldn't send the code right now. Try again in a minute." };
    }
    throw error;
  }
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      "invalid-phone":
        phone.trim() === ""
          ? "Enter the new mobile number."
          : "That doesn't look like an Indian mobile number — 10 digits starting 6–9.",
      "same-number": "That is already the number on this account.",
      cooldown: "Code already sent — wait 30 seconds before requesting another.",
      "hourly-limit": "Too many codes for that number. Try again in an hour.",
      busy: "We're sending a lot of codes right now. Try again in a few minutes.",
    };
    return { step: previous.step, error: message[result.reason] };
  }
  const normalized = normalizePhone(phone);
  return { step: "code", phone: normalized.ok ? normalized.phone : phone };
}

export async function confirmPhoneChangeAction(
  previous: PhoneChangeState,
  formData: FormData,
): Promise<PhoneChangeState> {
  const session = await currentSession();
  if (session === null) {
    redirect("/login?next=/account");
  }
  // STEP-UP AT CONFIRM TOO. Checking only at the request let a stale session
  // finish a change a fresh session had started — and `previous.phone` is the
  // client's own state (security review, launch Phase 5).
  if (!signedInRecently(session)) {
    return {
      step: previous.step,
      ...(previous.phone === undefined ? {} : { phone: previous.phone }),
      error: SIGN_IN_AGAIN,
    };
  }
  /*
   * WHICH NUMBER. The confirm form runs its own `useActionState`, so its
   * `previous` is the CONFIRM state — which starts `{ step: "idle" }` and has
   * never held the number the REQUEST step accepted. Reading only `previous`
   * sent "" on the first try, every time: "Start again — that number could not
   * be read", and an email-only account could never attach a phone (the
   * register page's dead end, one layer down). The form now carries the number
   * it is confirming, and that wins: after "use a different number" the
   * confirm state still remembers the OLD one. Trust is unchanged — `previous`
   * was client state too; the code is what proves the handset, and it is bound
   * to this person, this number and this purpose in `consumeCode`.
   */
  const submitted = formString(formData, "phone");
  const target = submitted !== "" ? submitted : (previous.phone ?? "");
  const result = await confirmPhoneChange(db, {
    personId: session.personId,
    newPhone: target,
    code: formString(formData, "code"),
  });
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      invalid:
        result.attemptsLeft === undefined
          ? "That code didn't match. Request a new one."
          : `That code didn't match. ${String(result.attemptsLeft)} attempts left.`,
      expired: "That code has expired. Request a new one.",
      locked: "Too many attempts. Request a new code.",
      // Named plainly rather than hidden behind "something went wrong": the
      // person is holding the handset, so they have learned a fact about a
      // number they control, and a vague refusal here is a support ticket.
      taken: "That number already signs in to another account.",
      "invalid-phone": "Start again — that number could not be read.",
      "no-person": "Sign in again and retry.",
    };
    return { step: "code", phone: target, error: message[result.reason] };
  }

  await logSecurityEvent(session.personId, "auth.phone.changed");
  /*
   * A PHONE CHANGE EVICTS EVERY OTHER SESSION.
   *
   * The credential this account signs in with has just moved, and any session
   * opened against the OLD one is now a key to a door that has been rekeyed.
   * Leaving them alive meant a lurking session — the exact thing somebody
   * changing their number in a hurry is usually worried about — simply carried
   * on (audit PA-1 §9, §25).
   *
   * It also makes this flow useful as a recovery action: a person who suspects
   * their account has been reached can move their number and, in the same
   * step, put everyone else out.
   *
   * NOT the whole fix, and worth being exact about what remains. A session
   * thief can still perform this change, because the flow deliberately does not
   * ask for the OLD number — requiring it would leave "I lost my phone" as
   * unrecoverable as it was before, which is a real person's real problem. The
   * remaining mitigation is a step-up against something the thief is unlikely
   * to hold and the owner still does — a passkey assertion where one is
   * enrolled — and that is tracked, not done here (PA-1R 5.1).
   */
  await revokeOtherSessions(db, session.personId, session.sessionId);
  /*
   * Tell the OUTGOING number, and never fail the change on it.
   *
   * This is the compensating control for the one thing this flow does not
   * verify: it does not ask for the old number, because requiring it would
   * leave "I lost my phone" exactly as unrecoverable as before. So a stolen
   * session could move a number — and the number it moved away from is told
   * while somebody can still read it.
   *
   * Best effort by construction. The change has committed; a provider outage
   * must cost a warning message, never leave the account half-moved.
   */
  try {
    await notifyPhoneChanged(
      session.personId,
      result.previousPhone,
      result.newPhone,
      await currentRequestContext(),
    );
  } catch {
    // Deliberately swallowed. See above.
  }
  return { step: "idle", done: true };
}

async function notifyPhoneChanged(
  personId: string,
  previousPhone: string | null,
  newPhone: string,
  context: RequestContext,
): Promise<void> {
  if (previousPhone === null) {
    // An email-anchored account attaching its FIRST number (0062). There is no
    // old handset, so there is nobody to warn — and the security ledger row
    // written by the caller records the attach either way.
    return;
  }
  /*
   * Two halves, each best effort and neither waiting on the other: the text to
   * the OUTGOING number (WhatsApp for an owner who opted in, else SMS where a
   * gateway exists — messaging/account-alert.ts), and the email to the
   * verified address, which since SMS was deferred is the warning most owners
   * actually get.
   */
  await Promise.allSettled([
    sendAccountAlert(db, {
      personId,
      phone: previousPhone,
      key: "security.phone_changed",
      slots: { last4: newPhone.slice(-4) },
    }),
    verifiedEmailOf(db, personId).then((email) =>
      notifyPhoneChangedByEmail(db, email, newPhone, undefined, personId, context),
    ),
  ]);
}

/**
 * ADDING A VERIFIED EMAIL ADDRESS.
 *
 * The email delivery adapter has refused every document with `no_email_on_file`
 * since it was written, correctly: this product has never collected an address.
 * Its own comment named the three missing pieces — a column, a form field and a
 * verification flow — and this is the last of them.
 *
 * The address is written only once a code sent to that mailbox comes back. An
 * unverified address is a liability rather than a channel: a mistyped domain
 * would put a club's receipt, with a name and an amount on it, into a
 * stranger's inbox.
 */

/** The address on the account, and whether it has been confirmed. */
export async function accountEmail(): Promise<{ email: string | null; verified: boolean }> {
  const session = await currentSession();
  if (session === null) {
    return { email: null, verified: false };
  }
  const [row] = await db
    .select({ email: people.email, verifiedAt: people.emailVerifiedAt })
    .from(people)
    .where(eq(people.id, session.personId))
    .limit(1);
  return { email: row?.email ?? null, verified: row?.verifiedAt != null };
}

export interface EmailChangeState {
  step: "idle" | "code";
  email?: string;
  error?: string;
  done?: boolean;
}

export async function requestEmailVerificationAction(
  previous: EmailChangeState,
  formData: FormData,
): Promise<EmailChangeState> {
  const session = await currentSession();
  if (session === null) {
    redirect("/login?next=/account");
  }
  if (!signedInRecently(session)) {
    return { step: previous.step, error: SIGN_IN_AGAIN };
  }
  const raw = formString(formData, "email");
  const result = await requestEmailVerification(db, {
    personId: session.personId,
    email: raw,
    requestIp: await requestIp(),
    globalPerHour: env.OTP_GLOBAL_HOURLY_CAP,
  });
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      "invalid-email":
        raw.trim() === "" ? "Enter an email address." : "That doesn't look like an email address.",
      "same-email": "That address is already confirmed on this account.",
      "hourly-limit": "Too many confirmation emails. Try again in an hour.",
      busy: "We're sending a lot of email right now. Try again in a few minutes.",
    };
    return { step: previous.step, error: message[result.reason] };
  }
  try {
    await sendSignInCodeMail(
      db,
      result.email,
      result.code,
      "email_change",
      session.personId,
      await currentRequestContext(),
    );
  } catch (error) {
    if (error instanceof MailSendError) {
      logger().warn({ reason: error.message }, "email.send_failed");
      // The code is already minted and will simply go unused. Saying so beats a
      // crash screen, and beats a code step for a message that never arrived.
      return { step: "idle", error: "We couldn't send that email right now. Try again shortly." };
    }
    throw error;
  }
  return { step: "code", email: result.email };
}

export async function confirmEmailVerificationAction(
  previous: EmailChangeState,
  formData: FormData,
): Promise<EmailChangeState> {
  const session = await currentSession();
  if (session === null) {
    redirect("/login?next=/account");
  }
  const result: EmailVerificationResult = await confirmEmailVerification(db, {
    personId: session.personId,
    code: formString(formData, "code"),
  });
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      invalid:
        result.attemptsLeft === undefined
          ? "That code didn't match. Request a new one."
          : `That code didn't match. ${String(result.attemptsLeft)} attempts left.`,
      expired: "That code has expired. Request a new one.",
      locked: "Too many attempts. Request a new code.",
      // Named plainly: the person holds the mailbox, so they have learned a
      // fact about an address they control.
      taken: "That address is already confirmed on another account.",
    };
    return { step: "code", email: previous.email ?? "", error: message[result.reason] };
  }
  await logSecurityEvent(session.personId, "profile.email.verified");
  // Same rule as a phone change: a new way into the account is the moment to
  // close every other door. A session that planted this address from a stolen
  // cookie cannot outlive it, and the person here keeps theirs.
  await revokeOtherSessions(db, session.personId, session.sessionId);
  /*
   * Tell the OUTGOING address, and never fail the change on it — the phone
   * change's compensating control, which this path lacked (gate P1-6). The
   * address is the sign-in credential: a stolen session that moves it has
   * just signed the owner out everywhere, and the old inbox is the one place
   * they can still be told.
   */
  try {
    const outcome = await notifyEmailChanged(
      db,
      result.previousEmail,
      result.email,
      undefined,
      session.personId,
      await currentRequestContext(),
    );
    if (outcome === "failed") {
      logger().warn("email.change_notice_failed");
    }
  } catch {
    // Deliberately swallowed: the change has committed.
  }
  // And the account's phone, on WhatsApp for an owner who opted in — the one
  // channel somebody who moved the address from a stolen session does not
  // also hold. A first address (nothing was changed) warns nobody.
  if (result.previousEmail !== null && result.previousEmail !== result.email) {
    try {
      const [owner] = await db
        .select({ phone: people.phone })
        .from(people)
        .where(eq(people.id, session.personId))
        .limit(1);
      if (owner?.phone != null) {
        await sendAccountAlert(db, {
          personId: session.personId,
          phone: owner.phone,
          key: "security.email_changed",
          slots: { email: maskEmail(result.email) },
        });
      }
    } catch {
      // Same rule: the change has committed.
    }
  }
  revalidatePath("/account");
  return { step: "idle", done: true, email: result.email };
}

/**
 * "I have read my inbox up to here" (email programme PR16) — the newest notice
 * the person just saw. The watermark lives on the person, so every device
 * agrees; it only moves forward, and never past now.
 */
export async function markInboxSeenAction(upTo: string): Promise<{ ok: boolean }> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false };
  }
  const at = new Date(upTo);
  if (Number.isNaN(at.getTime())) {
    return { ok: false };
  }
  await markInboxSeen(session.personId, at);
  return { ok: true };
}
