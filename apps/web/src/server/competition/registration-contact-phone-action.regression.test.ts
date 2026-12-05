/**
 * THE REGISTER ACTION WHILE PHONE CODES ARE OFF (audit 2026-12 review).
 *
 * `registration-contact-phone.regression.test.ts` proves the writer. This
 * drives `submitRegistrationAction` the way the form posts it, for the three
 * things only the action decides:
 *   - the mode is the server's: nothing a client adds to the form switches it;
 *   - a number typed on the registration is unverified and never texted, so no
 *     `sms.transactional` consent is recorded on its strength;
 *   - a WhatsApp opt-in from an account with no number is ignored (the tick is
 *     hidden in that mode — this is the server half).
 */
import { createHash, randomBytes } from "node:crypto";

import {
  auditLog,
  competitions as competitionsTable,
  consentRecords,
  createDb,
  grants as grantsTable,
  newId,
  organizations,
  orgMembers,
  people,
  registrations,
  sessions,
  teams as teamsTable,
} from "@desiauction/db";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let sessionToken = "";
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name.endsWith("da_session") && sessionToken !== "" ? { value: sessionToken } : undefined,
      set: () => undefined,
      delete: () => undefined,
    }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
// Notices sent after the response need a request scope; they have their own suites.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
const mode = vi.hoisted(() => ({ phoneCodes: true }));
vi.mock("../auth/phone-codes", () => ({ phoneCodesOn: () => mode.phoneCodes }));

const { env } = await import("../../env");
const { submitRegistrationAction } = await import("./actions");
const { createOrg } = await import("../orgs/orgs");
const { advanceCompetition, createCompetition, resolveCompetition } =
  await import("./competitions");
const { purgeOrg } = await import("../test-support/purge-org");

const handle = createDb(env.DATABASE_URL);
const db = handle.db;
const RUN = String(Date.now()).slice(-7);
const seeded: string[] = [];
let org = { id: "", name: "", slug: "" };
let season = { id: "", slug: "" };

async function signedInEmailOnly(tag: string): Promise<string> {
  const id = newId();
  await db.insert(people).values({
    id,
    email: `action-${tag}-${RUN}@example.test`,
    emailVerifiedAt: new Date(),
    name: `Action ${tag}`,
  });
  seeded.push(id);
  sessionToken = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    id: newId(),
    personId: id,
    tokenHash: createHash("sha256").update(sessionToken).digest("hex"),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return id;
}

function registrationForm(extra: Record<string, string>): FormData {
  const form = new FormData();
  form.set("role", "batter");
  form.set("publicationConsent", "true");
  form.set("publicationConsentText", "I understand what becomes public.");
  for (const [key, value] of Object.entries(extra)) {
    form.set(key, value);
  }
  return form;
}

async function purposesOf(personId: string): Promise<string[]> {
  const rows = await db
    .select({ purpose: consentRecords.purpose })
    .from(consentRecords)
    .where(eq(consentRecords.personId, personId));
  return rows.map((row) => row.purpose).sort();
}

async function rowOf(personId: string) {
  const [row] = await db
    .select({ contactPhone: registrations.contactPhone })
    .from(registrations)
    .where(and(eq(registrations.competitionId, season.id), eq(registrations.personId, personId)));
  return row;
}

beforeAll(async () => {
  const organizer = newId();
  await db.insert(people).values({ id: organizer, phone: `+9196${RUN}1`, name: "Action Org" });
  seeded.push(organizer);
  org = await createOrg(db, organizer, `Contact Action Org ${RUN}`);
  const created = await createCompetition(db, org.id, organizer, {
    sport: "cricket",
    name: `Contact Action Cup ${RUN}`,
    location: "Malad",
    startsOn: "2026-12-01",
    endsOn: "2026-12-20",
  });
  for (const status of ["setup", "registration_open"] as const) {
    const current = await resolveCompetition(db, organizer, created.slug);
    if (current === null) throw new Error("competition vanished");
    const advanced = await advanceCompetition(db, current, organizer, status);
    if (!advanced.ok) throw new Error(`could not reach ${status}`);
  }
  season = { id: created.id, slug: created.slug };
}, 60_000);

afterAll(async () => {
  if (org.id !== "") {
    await purgeOrg(db, org.id);
    await db.delete(registrations).where(eq(registrations.orgId, org.id));
    await db.delete(teamsTable).where(eq(teamsTable.orgId, org.id));
    await db.delete(competitionsTable).where(eq(competitionsTable.orgId, org.id));
    await db.delete(grantsTable).where(eq(grantsTable.scopeId, org.id));
    await db.delete(orgMembers).where(eq(orgMembers.orgId, org.id));
    await db.delete(auditLog).where(eq(auditLog.scopeId, org.id));
    await db.delete(organizations).where(eq(organizations.id, org.id));
  }
  if (seeded.length > 0) {
    await db.delete(consentRecords).where(inArray(consentRecords.personId, seeded));
    await db.delete(sessions).where(inArray(sessions.personId, seeded));
    await db.delete(auditLog).where(inArray(auditLog.actor, seeded));
    await db.delete(people).where(inArray(people.id, seeded));
  }
  await handle.sql.end({ timeout: 5 });
});

describe("the mode is the server's", () => {
  it("refuses a phoneless account while codes are on, whatever the client posts", async () => {
    mode.phoneCodes = true;
    const id = await signedInEmailOnly("mode");
    const result = await submitRegistrationAction(
      season.slug,
      {},
      registrationForm({
        contactPhone: `97${RUN}2`,
        // Every way a client might try to say "codes are off".
        phoneCodes: "false",
        phoneCodesOn: "false",
        OTP_PROVIDER: "none",
        mode: "contact",
      }),
    );
    expect(result.done).toBeUndefined();
    expect(result.error).toMatch(/Add a mobile number to your account/);
    expect(await rowOf(id)).toBeUndefined();
    expect(await purposesOf(id)).toEqual([]);
  });
});

describe("phone codes off — what the action records", () => {
  it("stores the typed number and records no SMS consent and no WhatsApp opt-in", async () => {
    mode.phoneCodes = false;
    const id = await signedInEmailOnly("consent");
    const result = await submitRegistrationAction(
      season.slug,
      {},
      registrationForm({
        contactPhone: `97${RUN}3`,
        // The tick is hidden in this mode; a forged one must change nothing.
        whatsappOptIn: "true",
        whatsappConsentText: "forged",
        whatsappLanguage: "hi",
      }),
    );
    expect(result).toEqual({ done: true });
    expect((await rowOf(id))?.contactPhone).toBe(`+9197${RUN}3`);
    expect(await purposesOf(id)).toEqual(["publication"]);
  });

  it("still records SMS consent for an account with a verified number", async () => {
    mode.phoneCodes = false;
    const id = await signedInEmailOnly("verified");
    await db
      .update(people)
      .set({ phone: `+9197${RUN}4` })
      .where(eq(people.id, id));
    const result = await submitRegistrationAction(
      season.slug,
      {},
      registrationForm({ contactPhone: `97${RUN}5` }),
    );
    expect(result).toEqual({ done: true });
    expect((await rowOf(id))?.contactPhone).toBeNull();
    expect(await purposesOf(id)).toEqual(["publication", "sms.transactional"]);
  });
});
