// SEC-04 (audit 2026-12): five anonymous code requests used to lock a phone
// number (or mailbox) out of sign-in for an hour, because the cap counted per
// number no matter who asked. These pin the replacement against real Postgres:
// the five-an-hour cap is per requester (address + browser), and a much higher
// per-number ceiling bounds what everybody together can make the platform send.
import { createDb, emailVerifications, otpCodes, type DbHandle } from "@desiauction/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { env } from "../../env";
import { requestEmailLogin } from "./email-login";
import { MAX_PER_HOUR_PER_PHONE, requestOtp } from "./otp";
import type { OtpSender } from "./otp-sender";

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;

const RUN = String(Date.now()).slice(-7);
const VICTIM = `+9186${RUN}0`;
const SHARED = `+9186${RUN}1`;
const CEILING = `+9186${RUN}2`;
const LEGACY = `+9186${RUN}3`;
const PHONES = [VICTIM, SHARED, CEILING, LEGACY];
const MAILBOX = `owner${RUN}@example.test`;
const NET = `198.51.${String(Number(RUN.slice(-2)) + 1)}`;

/** Counts what would have been paid for; never touches a provider. */
function countingSender(): { sender: OtpSender; sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    sender: {
      channel: "sms",
      send: (phone: string) => {
        sent.push(phone);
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
  device: string | null,
): Promise<{ ok: boolean; reason?: string }> {
  const result = await requestOtp(db, sender, phone, ip, "login", 1_000_000, undefined, device);
  await settle(phone);
  return result;
}

afterAll(async () => {
  await db.delete(otpCodes).where(inArray(otpCodes.phone, PHONES));
  await db.delete(emailVerifications).where(eq(emailVerifications.email, MAILBOX));
  await handle.sql.end();
});

describe("SEC-04: a stranger cannot lock somebody else's number out of sign-in", () => {
  it("five anonymous requests spend the stranger's allowance, not the owner's", async () => {
    const { sender, sent } = countingSender();
    for (let i = 0; i < 5; i++) {
      expect((await ask(sender, VICTIM, `${NET}.10`, "stranger-browser")).ok).toBe(true);
    }
    // The stranger's sixth is refused...
    expect(await ask(sender, VICTIM, `${NET}.10`, "stranger-browser")).toEqual({
      ok: false,
      reason: "hourly-limit",
    });
    // ...and the owner, on their own connection, still gets a code.
    expect((await ask(sender, VICTIM, `${NET}.20`, "owner-phone")).ok).toBe(true);
    expect(sent).toHaveLength(6);
  });

  it("on one shared address (venue Wi-Fi), the owner's browser keeps its own allowance", async () => {
    const { sender } = countingSender();
    for (let i = 0; i < 5; i++) {
      await ask(sender, SHARED, `${NET}.30`, "stranger-browser");
    }
    expect((await ask(sender, SHARED, `${NET}.30`, "stranger-browser")).ok).toBe(false);
    expect((await ask(sender, SHARED, `${NET}.30`, "owner-phone")).ok).toBe(true);
  });

  it("the per-number ceiling bounds what everybody together can make it send", async () => {
    const { sender, sent } = countingSender();
    let accepted = 0;
    // Five browsers on each of eight addresses: 40 requesters' worth of asks.
    for (let address = 0; address < 8; address++) {
      for (let browser = 0; browser < 5; browser++) {
        if (
          (await ask(sender, CEILING, `${NET}.${String(40 + address)}`, `b${String(browser)}`)).ok
        ) {
          accepted += 1;
        }
      }
    }
    expect(accepted).toBe(MAX_PER_HOUR_PER_PHONE);
    expect(sent).toHaveLength(MAX_PER_HOUR_PER_PHONE);
    // Above the per-address cap (20), so no single address can reach it.
    expect(MAX_PER_HOUR_PER_PHONE).toBeGreaterThan(20);
  });

  it("a caller that names no requester keeps the old per-number cap of five", async () => {
    const { sender } = countingSender();
    for (let i = 0; i < 5; i++) {
      expect((await ask(sender, LEGACY, null, null)).ok).toBe(true);
    }
    expect((await ask(sender, LEGACY, null, null)).ok).toBe(false);
  });

  it("the email door counts per requester the same way", async () => {
    for (let i = 0; i < 5; i++) {
      const result = await requestEmailLogin(db, {
        email: MAILBOX,
        requestIp: `${NET}.60`,
        requestDevice: "stranger-browser",
      });
      expect(result.ok).toBe(true);
    }
    expect(
      await requestEmailLogin(db, {
        email: MAILBOX,
        requestIp: `${NET}.60`,
        requestDevice: "stranger-browser",
      }),
    ).toEqual({ ok: false, reason: "hourly-limit" });
    const owner = await requestEmailLogin(db, {
      email: MAILBOX,
      requestIp: `${NET}.70`,
      requestDevice: "owner-phone",
    });
    expect(owner.ok).toBe(true);
  });
});
