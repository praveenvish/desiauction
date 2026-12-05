import { describe, expect, it, vi } from "vitest";

/*
 * Audit SEC-N2: these read actions threw a TypeError (or "Functions cannot be
 * passed directly to Client Components") when called with an argument
 * missing, and `registrationRowsAction` threw for every caller before its gate.
 * A server action is a public endpoint; a malformed call is refused cleanly,
 * before the session is even read.
 */
const requireSession = vi.fn(() => Promise.reject(new Error("session must not be read")));
vi.mock("../auth/actions", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireSession,
}));

const { registrationDashboard, registrationRowsAction } = await import("./actions");
const { fixtureDashboard, scheduleView, standingsView } = await import("./fixture-actions");

type Loose = (...args: unknown[]) => Promise<unknown>;
const call = (action: unknown, ...args: unknown[]) => (action as Loose)(...args);

describe("read actions refuse a missing argument", () => {
  it("answers null instead of throwing", async () => {
    await expect(call(registrationDashboard, "demo-premier-league")).resolves.toBeNull();
    await expect(call(registrationDashboard)).resolves.toBeNull();
    await expect(call(fixtureDashboard, "demo-premier-league")).resolves.toBeNull();
    await expect(call(scheduleView, "demo-premier-league")).resolves.toBeNull();
    await expect(call(standingsView)).resolves.toBeNull();
  });

  it("refuses a missing player list for everyone, before the gate", async () => {
    await expect(call(registrationRowsAction, "demo-premier-league")).resolves.toEqual({
      ok: false,
      error: "Not available.",
    });
    await expect(call(registrationRowsAction)).resolves.toEqual({
      ok: false,
      error: "Not available.",
    });
  });

  it("never reached the session for any of them", () => {
    expect(requireSession).not.toHaveBeenCalled();
  });
});
