import {
  auditLog,
  competitions,
  consentRecords,
  createDb,
  grants,
  newId,
  notificationSwitches,
  organizations,
  orgMembers,
  people,
  registrations,
  suppressions,
  type DbHandle,
} from "@desiauction/db";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { env } from "../../env";
import type { PlanChannels } from "../messaging/outbox";
import { invalidatePlatformSwitches } from "../messaging/platform-switches";
import { setWhatsappOptIn, type PersonalWhatsAppSender } from "../messaging/whatsapp";
import { purgeOrg } from "../test-support/purge-org";
import { createOrg } from "../orgs/orgs";
import { createCompetition } from "./competitions";
import { decidedPeople, planDecisionNotices } from "./decision-plan";

/*
 * AUDIT PROD-06, against real Postgres: the organizer's "who will hear" toast
 * is counted by the outbox's own gate — the WhatsApp template mapping, the
 * admin's switch, the STOP list — and never promises SMS for a number nobody
 * verified.
 */

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;
const RUN = String(Date.now()).slice(-7);

const organizer = newId();
const texter = newId(); // phone, opted in to WhatsApp, no email
const stopped = newId(); // phone, opted in, sent STOP
const mailOnly = newId(); // no phone, verified email
const nobody = newId(); // no phone, an unverified email
const contactOnly = newId(); // no phone, unverified email; the registration carries an unverified contact_phone
const ids = [organizer, texter, stopped, mailOnly, nobody, contactOnly];
const STOPPED_PHONE = `+9187${RUN}3`;

let orgId = "";
const registrationOf = new Map<string, string>();

const sender: PersonalWhatsAppSender = {
  send: () => Promise.reject(new Error("a plan never sends")),
};

function channels(input: { sms: boolean; template: boolean }): PlanChannels {
  return {
    sms: input.sms,
    whatsapp: {
      sender,
      templateName: (key) => (input.template ? `da_${key.replace(".", "_")}` : undefined),
      templateLanguages: () => null,
    },
  };
}

async function planFor(
  who: readonly string[],
  route: { sms: boolean; template: boolean },
  mailerReady = true,
) {
  const decided = await decidedPeople(
    db,
    who.map((id) => registrationOf.get(id) ?? ""),
  );
  return planDecisionNotices(
    decided,
    { orgId, event: "approve", mailerReady },
    { db, channels: channels(route) },
  );
}

beforeAll(async () => {
  await db.insert(people).values([
    { id: organizer, phone: `+9187${RUN}1`, name: "Plan Organizer" },
    { id: texter, phone: `+9187${RUN}2`, name: "Plan Texter" },
    { id: stopped, phone: STOPPED_PHONE, name: "Plan Stopped" },
    {
      id: mailOnly,
      phone: null,
      name: "Plan Mail",
      email: `plan-mail-${RUN}@example.test`,
      emailVerifiedAt: new Date(),
    },
    // An account needs a phone or an email; these two never verified theirs.
    { id: nobody, phone: null, name: "Plan Nobody", email: `plan-nobody-${RUN}@example.test` },
    {
      id: contactOnly,
      phone: null,
      name: "Plan Contact",
      email: `plan-contact-${RUN}@example.test`,
    },
  ]);
  const org = await createOrg(db, organizer, `Plan Club ${RUN}`);
  orgId = org.id;
  const season = await createCompetition(db, org.id, organizer, {
    sport: "cricket",
    name: `Plan League ${RUN}`,
    location: "Malad",
    startsOn: "2026-10-01",
    endsOn: "2026-10-30",
  });
  for (const personId of [texter, stopped, mailOnly, nobody, contactOnly]) {
    const id = newId();
    registrationOf.set(personId, id);
    await db.insert(registrations).values({
      id,
      orgId,
      competitionId: season.id,
      personId,
      role: "batter",
      ...(personId === contactOnly ? { contactPhone: `+9187${RUN}9` } : {}),
    });
  }
  await setWhatsappOptIn(db, { personId: texter, granted: true, source: "registration" });
  await setWhatsappOptIn(db, { personId: stopped, granted: true, source: "registration" });
  await setWhatsappOptIn(db, { personId: contactOnly, granted: true, source: "registration" });
  await db
    .insert(suppressions)
    .values({ id: newId(), contact: STOPPED_PHONE, channel: "sms", reason: "stop" });
});

async function switchesBack(): Promise<void> {
  await db
    .delete(notificationSwitches)
    .where(eq(notificationSwitches.kind, "registration.approved"));
  invalidatePlatformSwitches();
}

afterEach(switchesBack);

afterAll(async () => {
  await switchesBack();
  await db.delete(suppressions).where(eq(suppressions.contact, STOPPED_PHONE));
  await db.delete(registrations).where(eq(registrations.orgId, orgId));
  await purgeOrg(db, orgId);
  await db.delete(competitions).where(eq(competitions.orgId, orgId));
  await db.delete(grants).where(eq(grants.scopeId, orgId));
  await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
  await db.delete(auditLog).where(eq(auditLog.scopeId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(auditLog).where(inArray(auditLog.actor, ids));
  await db.delete(auditLog).where(inArray(auditLog.scopeId, ids));
  await db.delete(consentRecords).where(inArray(consentRecords.personId, ids));
  await db.delete(people).where(inArray(people.id, ids));
  await handle.sql.end();
});

const none = { whatsapp: 0, sms: 0, email: 0, unreachable: 0 };

describe("the decision toast's plan (PROD-06)", () => {
  it("counts WhatsApp for an opted-in player when the template is mapped", async () => {
    expect(await planFor([texter], { sms: false, template: true })).toEqual({
      ...none,
      whatsapp: 1,
    });
  });

  it("an unmapped WhatsApp template is no WhatsApp: SMS if a gateway exists, else nobody", async () => {
    expect(await planFor([texter], { sms: false, template: false })).toEqual({
      ...none,
      unreachable: 1,
    });
    expect(await planFor([texter], { sms: true, template: false })).toEqual({ ...none, sms: 1 });
  });

  it("the admin's WhatsApp switch off falls to SMS, and with SMS off too nobody", async () => {
    await db
      .insert(notificationSwitches)
      .values({ kind: "registration.approved", channel: "whatsapp", enabled: false });
    invalidatePlatformSwitches();
    expect(await planFor([texter], { sms: false, template: true })).toEqual({
      ...none,
      unreachable: 1,
    });
    expect(await planFor([texter], { sms: true, template: true })).toEqual({ ...none, sms: 1 });
    await db
      .insert(notificationSwitches)
      .values({ kind: "registration.approved", channel: "sms", enabled: false });
    invalidatePlatformSwitches();
    expect(await planFor([texter], { sms: true, template: true })).toEqual({
      ...none,
      unreachable: 1,
    });
  });

  it("a STOP-listed number gets no text on any app", async () => {
    expect(await planFor([stopped], { sms: true, template: true })).toEqual({
      ...none,
      unreachable: 1,
    });
  });

  it("a player with only a verified email is counted by email, and only with a mailer", async () => {
    expect(await planFor([mailOnly], { sms: true, template: true })).toEqual({
      ...none,
      email: 1,
    });
    expect(await planFor([mailOnly], { sms: true, template: true }, false)).toEqual({
      ...none,
      unreachable: 1,
    });
  });

  it("a player with no channel at all is counted as unreachable", async () => {
    expect(await planFor([nobody], { sms: true, template: true })).toEqual({
      ...none,
      unreachable: 1,
    });
  });

  it("an unverified contact_phone on the registration is never 'SMS'", async () => {
    const [row] = await db
      .select({ contactPhone: registrations.contactPhone })
      .from(registrations)
      .where(
        and(
          eq(registrations.personId, contactOnly),
          eq(registrations.id, registrationOf.get(contactOnly) ?? ""),
        ),
      );
    expect(row?.contactPhone).not.toBeNull();
    expect(await planFor([contactOnly], { sms: true, template: true })).toEqual({
      ...none,
      unreachable: 1,
    });
  });

  it("a bulk decision counts everyone at once", async () => {
    expect(
      await planFor([texter, stopped, mailOnly, nobody, contactOnly], {
        sms: true,
        template: true,
      }),
    ).toEqual({ whatsapp: 1, sms: 0, email: 1, unreachable: 3 });
  });
});
