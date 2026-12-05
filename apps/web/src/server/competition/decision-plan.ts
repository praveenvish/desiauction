import { people as peopleTable, registrations, type Db } from "@desiauction/db";
import { eq, inArray } from "drizzle-orm";

import type { NoticePlan } from "../../lib/decision-notice";
import { db as appDb } from "../db";
import { planChannels, planEmail, planText, type PlanChannels } from "../messaging/outbox";
import { whatsappOptInsOf, type WhatsAppConsent } from "../messaging/whatsapp";
import { TEMPLATE_FOR_EVENT, type NotifiableEvent } from "./registration-notify";

/** A decided player, as `notifyDecision` reads them: only `people.phone` gets a text. */
export interface DecidedPerson {
  readonly personId: string;
  readonly phone: string | null;
}

/**
 * The decided players' text numbers, read as `notifyDecision` reads them: the
 * account's verified `people.phone` only. A registration's `contact_phone` is
 * unverified contact data for the organizer and never texted (0129), so a
 * player with only that is counted by email or as nobody — never "SMS".
 */
export function decidedPeople(
  db: Db,
  registrationIds: readonly string[],
): Promise<DecidedPerson[]> {
  return db
    .select({ personId: peopleTable.id, phone: peopleTable.phone })
    .from(registrations)
    .innerJoin(peopleTable, eq(peopleTable.id, registrations.personId))
    .where(inArray(registrations.id, [...registrationIds]));
}

/** People asked at once; the rest wait, so a bulk approve does not drain the pool. */
const AT_ONCE = 8;

/**
 * WHO THE DECISION NOTICE WILL REACH, AND BY WHICH APP (audit PROD-06).
 *
 * The organizer's toast is counted from the outbox's own decision, not a copy
 * of it: `planText` is the drain's text gate (the admin's switch per app, the
 * STOP list, the person's and the club's switches, the WhatsApp template
 * mapping and the opt-in) followed by its SMS fallback, and `planEmail` its
 * verified-address and consent check. Asked on the drain's pool, for the row
 * `notifyDecision` will queue (kind = the event's template, the club's id).
 *
 * The WhatsApp opt-ins are read once for everybody (two queries), never one
 * pair per player.
 */
export async function planDecisionNotices(
  people: readonly DecidedPerson[],
  input: { readonly orgId: string; readonly event: NotifiableEvent; readonly mailerReady: boolean },
  deps: { readonly db?: Db; readonly channels?: PlanChannels } = {},
): Promise<NoticePlan> {
  const plan = { whatsapp: 0, sms: 0, email: 0, unreachable: 0 };
  if (people.length === 0) {
    return plan;
  }
  const db = deps.db ?? appDb;
  const channels = deps.channels ?? (await planChannels(db));
  const kind = TEMPLATE_FOR_EVENT[input.event];
  let consents: Promise<Map<string, WhatsAppConsent>> | null = null;
  const consentOf = async (personId: string): Promise<WhatsAppConsent> => {
    consents ??= whatsappOptInsOf(
      db,
      people.map((person) => person.personId),
    );
    return (await consents).get(personId) ?? { optedIn: false, language: "en" };
  };
  for (let start = 0; start < people.length; start += AT_ONCE) {
    const routes = await Promise.all(
      people.slice(start, start + AT_ONCE).map(async (person) => {
        const row = { kind, person_id: person.personId, org_id: input.orgId };
        const [text, email] = await Promise.all([
          planText(db, row, { phone: person.phone, templateKey: kind, channels, consentOf }),
          planEmail(db, row, input.mailerReady),
        ]);
        return { text, email };
      }),
    );
    for (const { text, email } of routes) {
      if (text !== null) {
        plan[text] += 1;
      }
      if (email) {
        plan.email += 1;
      }
      if (text === null && !email) {
        plan.unreachable += 1;
      }
    }
  }
  return plan;
}
