// OPS-03 (audit 2026-12): a failed sign-in code send wrote nothing to the log,
// so no on-box alert could fire. Now every failure is ONE error line,
// `auth.otp_send_failed`, with the provider and the reason — and never the
// phone, the address or the code.
import { createDb, otpCodes, type DbHandle } from "@desiauction/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";

const lines: { obj: unknown; msg: string }[] = [];
vi.mock("../logger", () => {
  const log = {
    error: (obj: unknown, msg: string) => lines.push({ obj, msg }),
    warn: () => undefined,
    info: () => undefined,
  };
  return { logger: () => log };
});

const { env } = await import("../../env");
const { logCodeSendFailed, requestOtp } = await import("./otp");
const { MailSendError } = await import("./email-sender");
const { OtpSendError } = await import("./otp-sender");

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;
const PHONE = `+9187${String(Date.now()).slice(-8)}`;

afterAll(async () => {
  await db.delete(otpCodes).where(eq(otpCodes.phone, PHONE));
  await handle.sql.end();
});

describe("OPS-03: a failed code send is one error line", () => {
  it("logs provider and reason for a provider failure, never the phone or the code", async () => {
    let code = "";
    const failing = {
      channel: "whatsapp" as const,
      provider: "whatsapp",
      send: (_phone: string, sent: string) => {
        code = sent;
        return Promise.reject(new OtpSendError("provider rejected send (status 401)", false));
      },
    };
    await expect(requestOtp(db, failing, PHONE, "192.0.2.7")).rejects.toBeInstanceOf(OtpSendError);
    const failed = lines.filter((line) => line.msg === "auth.otp_send_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.obj).toEqual({
      provider: "whatsapp",
      reason: "provider rejected send (status 401)",
      breakerOpen: false,
    });
    const written = JSON.stringify(failed);
    expect(code).toMatch(/^\d{6}$/);
    expect(written).not.toContain(code);
    expect(written).not.toContain(PHONE.slice(3));
  });

  it("logs an email sign-in code failure on the same line", () => {
    lines.length = 0;
    logCodeSendFailed("email:ses", new MailSendError("mail provider unreachable (ETIMEDOUT)"));
    expect(lines).toEqual([
      {
        obj: { provider: "email:ses", reason: "mail provider unreachable (ETIMEDOUT)" },
        msg: "auth.otp_send_failed",
      },
    ]);
  });

  it("a provider message that quotes the recipient is scrubbed before it is logged", () => {
    lines.length = 0;
    logCodeSendFailed(
      "email:smtp",
      new MailSendError("550 mailbox owner.name+x@example.test unavailable"),
    );
    logCodeSendFailed(
      "msg91",
      new OtpSendError("number +91 98765 43210 is on DND (status 400)", false),
    );
    expect(lines.map((line) => line.obj)).toEqual([
      { provider: "email:smtp", reason: "550 mailbox [email] unavailable" },
      { provider: "msg91", reason: "number [phone] is on DND (status 400)", breakerOpen: false },
    ]);
  });

  it("an unexpected error logs only its class name, whose message might carry a contact", () => {
    lines.length = 0;
    logCodeSendFailed("dev", new TypeError(`insert failed for ${PHONE}`));
    expect(lines[0]?.obj).toEqual({ provider: "dev", reason: "TypeError" });
  });
});
