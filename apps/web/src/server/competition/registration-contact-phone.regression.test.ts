/**
 * PERMANENT REGRESSION — registering while phone codes are off (audit 2026-12).
 *
 * With OTP_PROVIDER=none nobody can verify a number, and a player signed in by
 * email could not register at all: `submitRegistration` refused an account with
 * no phone, and the only way to add one sent a code that never goes. The
 * founder's ruling is "contact detail only": in that mode the number typed on
 * the form is kept ON THE REGISTRATION (`contact_phone`, 0129), unverified, and
 * never written to `people.phone` — so nobody can block or claim another
 * person's number through it. With a phone provider on, nothing changed.
 */
import {
  auditLog,
  competitions as competitionsTable,
  createDb,
  erasureRequests,
  grants as grantsTable,
  newId,
  organizations,
  orgMembers,
  people,
  registrations,
  teams as teamsTable,
  type DbHandle,
} from "@desiauction/db";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The mode is the SERVER's (OTP_PROVIDER) and nothing a caller passes can
// change it; tests switch it here, where `submitRegistration` reads it.
const mode = vi.hoisted(() => ({ phoneCodes: true }));
vi.mock("../auth/phone-codes", () => ({ phoneCodesOn: () => mode.phoneCodes }));

import { env } from "../../env";
import { executeErasure } from "../privacy/erasure";
import { purgeOrg } from "../test-support/purge-org";
import { createOrg } from "../orgs/orgs";
import { advanceCompetition, createCompetition, resolveCompetition } from "./competitions";
import { exportRegistrationsCsv, queryRegistrations, submitRegistration } from "./registrations";

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;

const RUN = String(Date.now()).slice(-7);
const ORGANIZER = `+9197${RUN}1`;
const ACCOUNT_PHONE = `+9197${RUN}2`;
// Typed the way people type it; stored in the one canonical shape.
const TYPED = `97${RUN}3`.replace(/^(\d{5})/, "$1 ");
const CONTACT = `+9197${RUN}3`;

const seeded: string[] = [];
let organizerId = "";
let org = { id: "", name: "", slug: "" };
let season = "";

async function person(values: { phone?: string | null; email?: string | null; name?: string }) {
  const id = newId();
  await db.insert(people).values({
    id,
    phone: values.phone ?? null,
    email: values.email ?? null,
    ...(values.name !== undefined ? { name: values.name } : {}),
    ...(values.email ? { emailVerifiedAt: new Date() } : {}),
  });
  seeded.push(id);
  return id;
}

const emailOnly = (tag: string) => person({ email: `contact-${tag}-${RUN}@example.test` });

async function rowOf(personId: string) {
  const [row] = await db
    .select({ contactPhone: registrations.contactPhone, id: registrations.id })
    .from(registrations)
    .where(and(eq(registrations.competitionId, season), eq(registrations.personId, personId)));
  return row;
}

async function accountPhone(personId: string) {
  const [row] = await db
    .select({ phone: people.phone })
    .from(people)
    .where(eq(people.id, personId));
  return row?.phone;
}

/** Enter `personId` with a typed number: the trailing positional argument. */
function enter(personId: string, typed: string | undefined, role = "batter") {
  return submitRegistration(
    db,
    season,
    org.id,
    personId,
    role,
    undefined,
    undefined,
    undefined,
    typed,
  );
}

beforeAll(async () => {
  organizerId = await person({ phone: ORGANIZER, name: "Contact Organizer" });
  org = await createOrg(db, organizerId, `Contact Phone Org ${RUN}`);
  const created = await createCompetition(db, org.id, organizerId, {
    sport: "cricket",
    name: `Contact Phone Cup ${RUN}`,
    location: "Malad",
    startsOn: "2026-12-01",
    endsOn: "2026-12-20",
  });
  for (const status of ["setup", "registration_open"] as const) {
    const current = await resolveCompetition(db, organizerId, created.slug);
    if (current === null) throw new Error("competition vanished");
    const advanced = await advanceCompetition(db, current, organizerId, status);
    if (!advanced.ok) throw new Error(`could not reach ${status}`);
  }
  season = created.id;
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
    await db.delete(erasureRequests).where(inArray(erasureRequests.personId, seeded));
    await db.delete(auditLog).where(inArray(auditLog.actor, seeded));
    await db.delete(auditLog).where(inArray(auditLog.subject, seeded));
    await db.delete(people).where(inArray(people.id, seeded));
  }
  await handle.sql.end();
});

describe("phone codes OFF — the number is contact data on the registration", () => {
  beforeEach(() => {
    mode.phoneCodes = false;
  });

  it("accepts an account with no phone and stores the typed number on the registration", async () => {
    const id = await emailOnly("a");
    const result = await enter(id, TYPED);
    expect(result).toMatchObject({ ok: true });
    expect((await rowOf(id))?.contactPhone).toBe(CONTACT);
    // NEVER the account's: not verified, not a credential, not an identity.
    expect(await accountPhone(id)).toBeNull();
  });

  it("lets somebody else register with the very same number — nobody can block it", async () => {
    const other = await emailOnly("b");
    const result = await enter(other, CONTACT, "bowler");
    expect(result).toMatchObject({ ok: true });
    expect((await rowOf(other))?.contactPhone).toBe(CONTACT);
    expect(await accountPhone(other)).toBeNull();
  });

  it("does not claim the number from — or attach it to — an account that holds it", async () => {
    const holder = await person({ phone: ACCOUNT_PHONE, name: "Real Holder" });
    const stranger = await emailOnly("c");
    const result = await enter(stranger, ACCOUNT_PHONE);
    expect(result).toMatchObject({ ok: true });
    expect(await accountPhone(stranger)).toBeNull();
    expect(await accountPhone(holder)).toBe(ACCOUNT_PHONE);
    // The holder has no registration because of it.
    expect(await rowOf(holder)).toBeUndefined();
  });

  it("refuses a missing or malformed number, and writes nothing", async () => {
    const id = await emailOnly("d");
    for (const phone of [undefined, "", "12345", "not a number"]) {
      const result = await enter(id, phone);
      expect(result).toEqual({ ok: false, reason: "invalid_contact_phone" });
    }
    expect(await rowOf(id)).toBeUndefined();
  });

  it("refuses the numbers people type to fill a cell, by the import's own rule", async () => {
    const id = await emailOnly("g");
    for (const phone of ["98765 43210", "9000000000"]) {
      expect(await enter(id, phone)).toEqual({ ok: false, reason: "invalid_contact_phone" });
    }
    expect(await rowOf(id)).toBeUndefined();
  });

  it("answers duplicate, not a number complaint, to somebody already registered", async () => {
    const id = await emailOnly("h");
    expect(await enter(id, `+9197${RUN}5`)).toMatchObject({ ok: true });
    expect(await enter(id, "")).toEqual({ ok: false, reason: "duplicate" });
    expect(await enter(id, `+9197${RUN}5`)).toEqual({ ok: false, reason: "duplicate" });
  });

  it("drops a stale typed number when the person rejoins holding a verified one", async () => {
    const id = await emailOnly("i");
    expect(await enter(id, `+9197${RUN}6`)).toMatchObject({ ok: true });
    const before = await rowOf(id);
    expect(before?.contactPhone).toBe(`+9197${RUN}6`);
    // Withdrawn, then a verified number arrives on the account (codes back on).
    await db
      .update(registrations)
      .set({ status: "withdrawn" })
      .where(eq(registrations.id, before?.id ?? ""));
    await db
      .update(people)
      .set({ phone: `+9197${RUN}7` })
      .where(eq(people.id, id));
    expect(await enter(id, `+9197${RUN}6`)).toMatchObject({ ok: true, registrationId: before?.id });
    expect((await rowOf(id))?.contactPhone).toBeNull();
  });

  it("uses the verified number of an account that has one, and stores no contact", async () => {
    const id = await person({ phone: `+9197${RUN}4`, name: "Has A Number" });
    const result = await enter(id, CONTACT);
    expect(result).toMatchObject({ ok: true });
    expect((await rowOf(id))?.contactPhone).toBeNull();
  });

  it("shows the organizer the number, marked unverified, in the list and the export", async () => {
    const page = await queryRegistrations(db, season, { page: 1, pageSize: 100 });
    const typed = page.rows.filter((row) => row.contactPhone === CONTACT);
    expect(typed.length).toBeGreaterThanOrEqual(2);
    expect(typed.every((row) => row.phone === null)).toBe(true);
    // Searchable by it, like the verified number.
    const found = await queryRegistrations(db, season, {
      search: CONTACT.slice(-6),
      page: 1,
      pageSize: 100,
    });
    expect(found.rows.some((row) => row.contactPhone === CONTACT)).toBe(true);

    const { csv } = await exportRegistrationsCsv(db, season);
    expect(csv).toContain(`${CONTACT} (not verified)`);
  });
});

describe("phone codes ON — unchanged: a player needs a verified number on the account", () => {
  beforeEach(() => {
    mode.phoneCodes = true;
  });

  it("still refuses an account with no phone, whatever number was posted — nothing stored", async () => {
    const id = await emailOnly("e");
    const result = await enter(id, TYPED);
    expect(result).toEqual({ ok: false, reason: "no_phone" });
    expect(await rowOf(id)).toBeUndefined();
  });
});

describe("erasure blanks the contact number on the registration", () => {
  beforeEach(() => {
    mode.phoneCodes = false;
  });

  it("removes it with the rest of the entry's personal details", async () => {
    const id = await emailOnly("f");
    const entered = await enter(id, CONTACT);
    expect(entered).toMatchObject({ ok: true });
    expect((await rowOf(id))?.contactPhone).toBe(CONTACT);

    const requestId = newId();
    await db.insert(erasureRequests).values({ id: requestId, personId: id, status: "requested" });
    const erased = await executeErasure({ operatorId: organizerId, requestId, note: null });
    expect(erased).toMatchObject({ ok: true });
    const after = await rowOf(id);
    expect(after).toBeDefined();
    expect(after?.contactPhone).toBeNull();
  });
});
