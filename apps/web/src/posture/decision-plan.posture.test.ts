/**
 * RUNTIME POSTURE — the organizer's approve toast, as desiauction_app.
 *
 * Audit PROD-06 / C review. `notifyLater` reads the decided players from
 * `registrations` (FORCE ROW LEVEL SECURITY) inside the organizer's
 * withTenantDb, then asks the outbox drain's own gate on the app pool
 * (decision-plan.ts, allowlisted). Under the owner role every read is visible
 * and a lost boundary cannot show; here it would read nothing and the toast
 * would say "No message channel" for everyone — so the assertions are on the
 * plan's numbers.
 */
import { createDb, newId, withTenantDb } from "@desiauction/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PlanChannels } from "../server/messaging/outbox";
import type { PersonalWhatsAppSender } from "../server/messaging/whatsapp";

// Fixtures run as the OWNER; the code under test runs on the app pool the
// imported modules built from DATABASE_URL (desiauction_app).
const ownerHandle = createDb(process.env["OWNER_DATABASE_URL"] ?? "");
const owner = ownerHandle.db;
const { dbHandle, db: appDb } = await import("../server/db");
const { decidedPeople, planDecisionNotices } = await import("../server/competition/decision-plan");
const { createOrg } = await import("../server/orgs/orgs");
const { createCompetition } = await import("../server/competition/competitions");
const { purgeOrg } = await import("../server/test-support/purge-org");
const { setWhatsappOptIn } = await import("../server/messaging/whatsapp");

const RUN = String(Date.now()).slice(-7);
const organizerA = newId();
const organizerB = newId();
const playerA = newId(); // phone, verified email, opted in to WhatsApp
const playerB = newId(); // the same, in a club that switched registration messages off
const ids = [organizerA, organizerB, playerA, playerB];
const club = { a: "", b: "" };
const registration = { a: "", b: "" };

const sender: PersonalWhatsAppSender = {
  send: () => Promise.reject(new Error("a plan never sends")),
};
/** WhatsApp set up with the template mapped; no SMS gateway. */
const channels: PlanChannels = {
  sms: false,
  whatsapp: {
    sender,
    templateName: (key) => `da_${key.replace(".", "_")}`,
    templateLanguages: () => null,
  },
};

async function seedClub(organizer: string, player: string, label: string) {
  const org = await createOrg(owner, organizer, `Plan Posture ${label} ${RUN}`);
  const season = await createCompetition(owner, org.id, organizer, {
    sport: "cricket",
    name: `Plan Posture ${label} ${RUN}`,
    location: "Malad",
    startsOn: "2026-10-01",
    endsOn: "2026-10-30",
  });
  const id = newId();
  await ownerHandle.sql`
    insert into registrations (id, org_id, competition_id, person_id, role, status)
    values (${id}, ${org.id}, ${season.id}, ${player}, 'batter', 'submitted')
  `;
  return { orgId: org.id, registrationId: id };
}

beforeAll(async () => {
  const people = [
    [organizerA, 1, "Plan Org A"],
    [organizerB, 2, "Plan Org B"],
    [playerA, 3, "Plan Player A"],
    [playerB, 4, "Plan Player B"],
  ] as const;
  for (const [id, n, name] of people) {
    await ownerHandle.sql`
      insert into people (id, name, phone, email, email_verified_at)
      values (${id}, ${name}, ${`+9195${RUN}${String(n)}`}, ${`plan-posture-${RUN}-${String(n)}@example.test`}, now())
    `;
  }
  for (const player of [playerA, playerB]) {
    await setWhatsappOptIn(owner, { personId: player, granted: true, source: "registration" });
  }
  const a = await seedClub(organizerA, playerA, "A");
  const b = await seedClub(organizerB, playerB, "B");
  club.a = a.orgId;
  club.b = b.orgId;
  registration.a = a.registrationId;
  registration.b = b.registrationId;
  // Club B said no to registration texts and emails (org-scoped, FORCE RLS).
  for (const channel of ["sms", "email"]) {
    await ownerHandle.sql`
      insert into org_messaging_settings (id, org_id, topic, channel, enabled)
      values (${newId()}, ${club.b}, 'registration', ${channel}, false)
    `;
  }
});

afterAll(async () => {
  await ownerHandle.sql`delete from registrations where person_id = any(${ids})`;
  for (const orgId of [club.a, club.b]) {
    if (orgId !== "") {
      await ownerHandle.sql`delete from org_messaging_settings where org_id = ${orgId}`;
      await purgeOrg(owner, orgId);
    }
  }
  await ownerHandle.sql`delete from consent_records where person_id = any(${ids})`;
  await ownerHandle.sql`delete from audit_log where actor = any(${ids}) or scope_id = any(${ids})`;
  await ownerHandle.sql`delete from people where id = any(${ids})`;
  await ownerHandle.sql.end();
});

/** What notifyLater does: read inside the organizer's tenant transaction, then plan. */
async function planAs(organizer: string, orgId: string, registrationIds: string[]) {
  const decided = await withTenantDb(dbHandle, { personId: organizer, orgId }, (tx) =>
    decidedPeople(tx, registrationIds),
  );
  const plan = await planDecisionNotices(
    decided,
    { orgId, event: "approve", mailerReady: true },
    { channels },
  );
  return { decided, plan };
}

describe("POSTURE — the approve toast's plan as desiauction_app (PROD-06)", () => {
  it("names WhatsApp and email for an opted-in player of the organizer's club", async () => {
    const { decided, plan } = await planAs(organizerA, club.a, [registration.a]);
    expect(decided.map((row) => row.personId)).toEqual([playerA]);
    expect(plan).toEqual({ whatsapp: 1, sms: 0, email: 1, unreachable: 0 });
  });

  it("cannot read another club's people from inside this club's boundary", async () => {
    const { decided, plan } = await planAs(organizerA, club.a, [registration.b]);
    expect(decided, "a registration of club B was visible to club A").toEqual([]);
    expect(plan).toEqual({ whatsapp: 0, sms: 0, email: 0, unreachable: 0 });
  });

  it("reads nothing outside a tenant boundary — which is why the read is inside one", async () => {
    expect(await decidedPeople(appDb, [registration.a])).toEqual([]);
  });

  it("sees a club's own switch: club B turned registration messages off", async () => {
    const { decided, plan } = await planAs(organizerB, club.b, [registration.b]);
    expect(decided.map((row) => row.personId)).toEqual([playerB]);
    expect(plan, "the club's switch was not seen — the gate ran outside its org").toEqual({
      whatsapp: 0,
      sms: 0,
      email: 0,
      unreachable: 1,
    });
  });
});
