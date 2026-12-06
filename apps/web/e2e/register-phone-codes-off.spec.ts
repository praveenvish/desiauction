import {
  competitions,
  createDb,
  newId,
  organizations,
  otpCodes,
  people,
  registrations,
} from "@desiauction/db";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";

import { latestOtp } from "./otp";

/*
 * REGISTERING WHILE PHONE CODES ARE OFF (audit 2026-12).
 *
 * Production signs in by email (OTP_PROVIDER=none). A brand-new player who
 * did that could not register: the wizard's "Mobile" step asked for a code no
 * provider would send, and every other step waited behind it for ever. The
 * founder's ruling: in this mode the number is plain, unverified contact data
 * on the registration, and never written to the account.
 *
 * Needs a server started with OTP_PROVIDER=none (the harness then opens the
 * register page on the email door). CI runs it in its own step of the e2e job
 * with that setting (.github/workflows/ci.yml); the main run skips it, and
 * register-inline.spec.ts covers the verified-mobile path there.
 */

const STAMP = String(Date.now()).slice(-8);
const DB_URL =
  process.env["DATABASE_URL"] ?? "postgres://desiauction:desiauction@localhost:5433/desiauction";

test.skip(process.env["OTP_PROVIDER"] !== "none", "needs a server started with OTP_PROVIDER=none");

/** An open season, minted directly: the UI path is not under test. */
async function insertOpenSeason(
  visibility: "public" | "private" = "public",
): Promise<{ path: string; id: string; name: string }> {
  const handle = createDb(DB_URL, { max: 1 });
  try {
    const db = handle.db;
    const creator = newId();
    const orgId = newId();
    const id = newId();
    const tag = visibility === "public" ? STAMP : `p${STAMP}`;
    const slug = `codes-off-cup-${tag}`;
    const name = `Codes Off Cup ${tag}`;
    await db.insert(people).values({
      id: creator,
      phone: `+918${visibility === "public" ? "1" : "2"}${STAMP}`,
      name: "Codes Off Org",
    });
    await db.insert(organizations).values({
      id: orgId,
      name: `Codes Off Org ${tag}`,
      slug: `codes-off-org-${tag}`,
      createdBy: creator,
    });
    await db.insert(competitions).values({
      id,
      orgId,
      sport: "cricket",
      name,
      slug,
      status: "registration_open",
      visibility,
      location: "Malad, Mumbai",
      startsOn: "2026-12-10",
      endsOn: "2026-12-20",
      createdBy: creator,
    });
    return { path: `/seasons/${slug}/register`, id, name };
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
}

test("a new player signs in by email and registers with an unverified contact number", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const season = await insertOpenSeason();
  const address = `codesoff${STAMP}@example.test`;
  const typed = `95${STAMP}`;

  await page.goto(season.path);
  await expect(page.getByTestId("register-step-verify")).toBeVisible();
  // No phone door on this page while phone codes are off — as on /login.
  await expect(page.getByTestId("register-method-phone")).toHaveCount(0);
  await page.getByTestId("email-login-address").fill(address);
  await page.getByTestId("register-verify-cta").click();
  await expect(page.getByTestId("email-login-code")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("email-login-code").pressSequentially(await latestOtp(address));
  await page.getByTestId("email-login-verify").click();

  // The "Mobile" step is one field and Continue: no code, no "Send code".
  const mobile = page.getByTestId("register-step-mobile");
  await expect(mobile).toBeVisible({ timeout: 30_000 });
  await expect(mobile).toContainText("isn't verified");
  await expect(page.getByTestId("register-phone-send")).toHaveCount(0);
  await page.getByLabel("Mobile number").fill(typed);
  await page.getByTestId("register-contact-continue").click();

  await expect(page.getByTestId("register-step-profile")).toBeVisible();
  await page.getByLabel("Your name").fill("Codes Off Player");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: "Batter", exact: true }).check();
  await page.getByTestId("register-continue").click();
  await expect(page.getByTestId("register-summary-contact")).toContainText("not verified");
  await page.getByTestId("register-consent").check();
  await page.getByTestId("register-submit").click();
  await expect(page.getByTestId("registration-submitted")).toBeVisible({ timeout: 30_000 });

  // Stored on the registration — never on the account, and no code was minted.
  const handle = createDb(DB_URL, { max: 1 });
  try {
    const [row] = await handle.db
      .select({ contactPhone: registrations.contactPhone, accountPhone: people.phone })
      .from(registrations)
      .innerJoin(people, eq(people.id, registrations.personId))
      .where(eq(registrations.competitionId, season.id));
    expect(row).toEqual({ contactPhone: `+91${typed}`, accountPhone: null });
    const codes = await handle.db
      .select({ id: otpCodes.id })
      .from(otpCodes)
      .where(eq(otpCodes.phone, `+91${typed}`));
    expect(codes).toHaveLength(0);
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
});

// PROD-07 (founder D5): a private season's link goes through /login, which now
// names the league while its registration is open.
test("a private season's registration link signs in under the league's name", async ({ page }) => {
  const season = await insertOpenSeason("private");
  await page.goto(season.path);
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Register for ${season.name}`);
  await expect(page.getByTestId("email-login-address")).toBeVisible();
});
