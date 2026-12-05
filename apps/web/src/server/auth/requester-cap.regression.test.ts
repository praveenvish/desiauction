// SEC-04 (audit 2026-12): five anonymous code requests used to lock a phone
// number (or mailbox) out of sign-in for an hour, because the cap counted per
// number no matter who asked. These pin the replacement against real Postgres:
// the five-an-hour cap is per number AND client address, a per-number ceiling
// bounds what all addresses together can make the platform send, and a
// per-number wrong-guess budget holds however many codes were issued (audit D
// review). The lock-out is REDUCED, not removed: several addresses together can
// still reach the ceiling, and the admin clear is the remedy.
import { createDb, emailVerifications, otpCodes, people, type DbHandle } from "@desiauction/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { env } from "../../env";
import { requestEmailLogin, verifyEmailLogin } from "./email-login";
import { consumeCode, MAX_PER_HOUR_PER_PHONE, requestOtp, WRONG_GUESSES_PER_HOUR } from "./otp";
import type { OtpSender } from "./otp-sender";

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;

const RUN = String(Date.now()).slice(-7);
const VICTIM = `+9186${RUN}0`;
const SHARED = `+9186${RUN}1`;
const CEILING = `+9186${RUN}2`;
const LEGACY = `+9186${RUN}3`;
const GUESSED = `+9186${RUN}4`;
const PHONES = [VICTIM, SHARED, CEILING, LEGACY, GUESSED];
const MAILBOX = `owner${RUN}@example.test`;
const GUESSED_MAILBOX = `guessed${RUN}@example.test`;
const NET = `198.51.${String(Number(RUN.slice(-2)) + 1)}`;

/** Counts what would have been paid for; never touches a provider. */
function countingSender(): { sender: OtpSender; sent: string[]; codes: string[] } {
  const sent: string[] = [];
  const codes: string[] = [];
  return {
    sent,
    codes,
    sender: {
      channel: "sms",
      send: (phone: string, code: string) => {
        sent.push(phone);
        codes.push(code);
        return Promise.resolve();
      },
    },
  };
}

/** The 30-second resend cooldown only looks at pending codes; step past it. */
async function settle(phone: string): Promise<void> {
  await db.update(otpCodes).set({ consumedAt: new Date() }).where(eq(otpCodes.phone, phone));
}

async function ask(
  sender: OtpSender,
  phone: string,
  ip: string | null,
): Promise<{ ok: boolean; reason?: string }> {
  const result = await requestOtp(db, sender, phone, ip, "login", 1_000_000);
  await settle(phone);
  return result;
}

function wrongFor(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

afterAll(async () => {
  await db.delete(otpCodes).where(inArray(otpCodes.phone, PHONES));
  await db
    .delete(emailVerifications)
    .where(inArray(emailVerifications.email, [MAILBOX, GUESSED_MAILBOX]));
  await handle.sql.end();
});

describe("SEC-04: a stranger on one address cannot lock somebody else's number out", () => {
  it("five anonymous requests spend the stranger's address allowance, not the owner's", async () => {
    const { sender, sent } = countingSender();
    for (let i = 0; i < 5; i++) {
      expect((await ask(sender, VICTIM, `${NET}.10`)).ok).toBe(true);
    }
    // The stranger's sixth is refused...
    expect(await ask(sender, VICTIM, `${NET}.10`)).toEqual({ ok: false, reason: "hourly-limit" });
    // ...and the owner, on their own connection, still gets a code.
    expect((await ask(sender, VICTIM, `${NET}.20`)).ok).toBe(true);
    expect(sent).toHaveLength(6);
  });

  it("on one shared address (venue Wi-Fi) everybody shares that address's five", async () => {
    // Nothing the browser sends can buy a fresh allowance, so a stranger on the
    // owner's own network still blocks the owner there: switching to mobile
    // data, or the admin clear, is the way out.
    const { sender } = countingSender();
    for (let i = 0; i < 5; i++) {
      await ask(sender, SHARED, `${NET}.30`);
    }
    expect((await ask(sender, SHARED, `${NET}.30`)).ok).toBe(false);
    expect((await ask(sender, SHARED, `${NET}.31`)).ok).toBe(true);
  });

  it("the per-number ceiling bounds what all addresses together can make it send", async () => {
    const { sender, sent } = countingSender();
    let accepted = 0;
    for (let address = 0; address < 8; address++) {
      for (let i = 0; i < 5; i++) {
        if ((await ask(sender, CEILING, `${NET}.${String(40 + address)}`)).ok) {
          accepted += 1;
        }
      }
    }
    expect(MAX_PER_HOUR_PER_PHONE).toBe(15);
    expect(accepted).toBe(MAX_PER_HOUR_PER_PHONE);
    expect(sent).toHaveLength(MAX_PER_HOUR_PER_PHONE);
  });

  it("a caller with no client address keeps the old per-number cap of five", async () => {
    const { sender } = countingSender();
    for (let i = 0; i < 5; i++) {
      expect((await ask(sender, LEGACY, null)).ok).toBe(true);
    }
    expect((await ask(sender, LEGACY, null)).ok).toBe(false);
  });

  it("the email door counts per mailbox and address the same way", async () => {
    for (let i = 0; i < 5; i++) {
      const result = await requestEmailLogin(db, { email: MAILBOX, requestIp: `${NET}.60` });
      expect(result.ok).toBe(true);
    }
    expect(await requestEmailLogin(db, { email: MAILBOX, requestIp: `${NET}.60` })).toEqual({
      ok: false,
      reason: "hourly-limit",
    });
    const owner = await requestEmailLogin(db, { email: MAILBOX, requestIp: `${NET}.70` });
    expect(owner.ok).toBe(true);
  });
});

describe("audit D review: the wrong-guess budget holds however many codes were issued", () => {
  it("phone: after 25 wrong guesses in an hour even the right code is refused", async () => {
    expect(WRONG_GUESSES_PER_HOUR).toBe(25);
    const { sender, codes } = countingSender();
    // Five codes from five addresses, each burned by five wrong guesses.
    for (let i = 0; i < 5; i++) {
      expect((await requestOtp(db, sender, GUESSED, `${NET}.${String(80 + i)}`)).ok).toBe(true);
      const code = codes.at(-1) ?? "";
      for (let guess = 0; guess < 5; guess++) {
        await consumeCode(db, GUESSED, wrongFor(code));
      }
      // Step past the 30-second cooldown, still inside the hour.
      await db
        .update(otpCodes)
        .set({ createdAt: new Date(Date.now() - 60_000) })
        .where(eq(otpCodes.phone, GUESSED));
    }
    // A sixth code from yet another address: the budget, not the code, refuses.
    expect((await requestOtp(db, sender, GUESSED, `${NET}.90`)).ok).toBe(true);
    const fresh = codes.at(-1) ?? "";
    expect(await consumeCode(db, GUESSED, fresh)).toEqual({
      ok: false,
      reason: "locked",
      exhausted: true,
    });
    // Refused without spending one of the fresh code's own attempts.
    const rows = await db.select().from(otpCodes).where(eq(otpCodes.phone, GUESSED));
    const sum = rows.reduce((total, row) => total + row.attempts, 0);
    expect(sum).toBe(25);
  });

  it("email: after 25 wrong guesses in an hour even the right code is refused", async () => {
    for (let i = 0; i < 5; i++) {
      const asked = await requestEmailLogin(db, {
        email: GUESSED_MAILBOX,
        requestIp: `${NET}.${String(100 + i)}`,
      });
      const code = asked.ok ? (asked.code ?? "") : "";
      for (let guess = 0; guess < 5; guess++) {
        await verifyEmailLogin(db, { email: GUESSED_MAILBOX, code: wrongFor(code) });
      }
    }
    const asked = await requestEmailLogin(db, {
      email: GUESSED_MAILBOX,
      requestIp: `${NET}.110`,
    });
    expect(asked.ok).toBe(true);
    const fresh = asked.ok ? (asked.code ?? "") : "";
    expect(await verifyEmailLogin(db, { email: GUESSED_MAILBOX, code: fresh })).toEqual({
      ok: false,
      reason: "locked",
      exhausted: true,
    });
  });

  it("right guesses do not spend the budget", async () => {
    // A consumed code's last attempt was the right one and is not counted, so
    // an owner who signs in often never runs into the budget. A fresh mailbox:
    // five sign-ins, each after four wrong guesses (20 wrong), then a sixth
    // code still opens.
    const mailbox = `often${RUN}@example.test`;
    try {
      for (let i = 0; i < 5; i++) {
        const asked = await requestEmailLogin(db, {
          email: mailbox,
          requestIp: `${NET}.${String(120 + i)}`,
        });
        const code = asked.ok ? (asked.code ?? "") : "";
        for (let guess = 0; guess < 4; guess++) {
          await verifyEmailLogin(db, { email: mailbox, code: wrongFor(code) });
        }
        expect((await verifyEmailLogin(db, { email: mailbox, code })).ok).toBe(true);
      }
      const asked = await requestEmailLogin(db, { email: mailbox, requestIp: `${NET}.130` });
      const code = asked.ok ? (asked.code ?? "") : "";
      expect((await verifyEmailLogin(db, { email: mailbox, code })).ok).toBe(true);
    } finally {
      await db.delete(emailVerifications).where(eq(emailVerifications.email, mailbox));
      await db.delete(people).where(eq(people.email, mailbox));
    }
  });
});
