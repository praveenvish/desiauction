/**
 * WHO WILL HEAR ABOUT A DECISION, AND HOW (audit PROD-06).
 *
 * The approve / waitlist / decline toast used to say "SMS on its way" for every
 * player with a phone, without asking whether any text channel existed — and
 * production has none, so the organizer believed players were texted when, at
 * best, an email went. The server now counts each decided player by the
 * channel the message queue will actually use for them (its text route and
 * their verified email), and this turns that count into the toast's words.
 */
export interface NoticePlan {
  /** Players whose text goes by WhatsApp (opted in, WhatsApp configured). */
  readonly whatsapp: number;
  /** Players whose text goes by SMS (a gateway, or the dev inbox locally). */
  readonly sms: number;
  /** Players who also get an email (a verified address, a mailer). */
  readonly email: number;
  /** Players no channel reaches at all: the organizer must tell them. */
  readonly unreachable: number;
}

/** The toast's clause, or null when nobody was decided. */
export function noticeLine(plan: NoticePlan | undefined): string | null {
  if (plan === undefined) {
    return null;
  }
  const channels = [
    plan.whatsapp > 0 ? "WhatsApp" : null,
    plan.sms > 0 ? "SMS" : null,
    plan.email > 0 ? "email" : null,
  ].filter((name): name is string => name !== null);
  if (channels.length === 0) {
    return plan.unreachable > 0 ? "No message channel — tell them yourself" : null;
  }
  const named =
    channels.length === 1
      ? channels[0]
      : `${channels.slice(0, -1).join(", ")} and ${channels.at(-1) ?? ""}`;
  const line = `${(named ?? "").charAt(0).toUpperCase()}${(named ?? "").slice(1)} on ${
    channels.length === 1 ? "its" : "their"
  } way`;
  return plan.unreachable > 0
    ? `${line} · ${String(plan.unreachable)} with no channel — tell them yourself`
    : line;
}
