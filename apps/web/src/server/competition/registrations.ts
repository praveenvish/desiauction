import {
  DEFAULT_SPORT_KEY,
  deriveAge,
  describeAttributes,
  isBattingStyle,
  isBowlingStyle,
  isRoleIn,
  looksLikePlaceholderPhone,
  nameKey,
  normalizePhone,
  normalizeShareSource,
  registrationNumber,
  registrationTransition,
  toCsv,
  type FeeStatus,
  type PhotoTarget,
  sportPackFor,
  splitAttributeWrite,
  UNVERIFIED_PHONE_SUFFIX,
  type RegistrationStatus,
} from "@desiauction/core";
import {
  auctions,
  auditLog,
  competitions,
  lots,
  newId,
  people,
  registrations,
  teams,
  writeSurvivingConstraint,
  type Db,
} from "@desiauction/db";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { phoneCodesOn } from "../auth/phone-codes";
import { storage } from "../media";
import { resolveExportColumns, type ExportRows } from "../../lib/export-columns";
import { preSignedKind, type PreSignedKind } from "../../lib/pre-signed";
import { preSignedSql } from "./pre-signed";
import { shownName, shownPhotoConsentAt, shownPhotoKey } from "./shown-name";
import { containsPattern } from "../../lib/like-pattern";

// Registration reads + creation (IP-3 §4, doc 42). TRIAGE TRANSITIONS live only
// in registration-aggregate.ts; this module owns ENTRY into the competition —
// creating the row, and the one case where entry lands on a row that already
// exists (`reinstateWithdrawn`, below). The dashboard queries here are
// server-driven (search/filter/sort/pagination in SQL) so the client never loads
// the whole dataset (M-IP3-2 performance target).

/**
 * A pool handle or an open transaction. Entry runs on both: the self-service
 * and single-player paths hold a pool, the CSV import commits every row inside
 * ONE transaction and must reinstate through the same helper rather than
 * growing a second copy of the rule.
 */
type Writer = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export type SubmitResult =
  | { ok: true; registrationId: string }
  | {
      ok: false;
      reason: "invalid_role" | "not_open" | "duplicate" | "no_phone" | "invalid_contact_phone";
    };

/** Optional self-declared player profile captured at registration (parity §3.2).
 * Each field is validated here; invalid values are dropped, never persisted. */
export interface PlayerProfileInput {
  dateOfBirth?: string;
  /**
   * Cricket's two styles, by their own names. Kept for the callers that supply
   * them directly — the organizer's add-player dialog and the CSV import, both
   * of which map named spreadsheet columns onto named fields.
   */
  battingStyle?: string;
  bowlingStyle?: string;
  /**
   * EVERY SPORT'S OPTIONAL DETAIL, keyed by its pack's attribute keys.
   *
   * The public registration form posts this, and it is the half that was
   * missing: `registrations.attributes` is documented in the schema as where
   * "every sport added from football on" writes, and nothing in the product
   * ever wrote to it. Values are validated against the season's pack before a
   * single one is stored, and route themselves — cricket's two into their own
   * columns, everybody else's into the json.
   */
  attributes?: Record<string, string>;
}

type ProfileColumns = Partial<{
  dateOfBirth: string;
  battingStyle: string;
  bowlingStyle: string;
  attributes: Record<string, string>;
}>;

/** `batting_style` → `battingStyle`: the pack names columns, drizzle names keys. */
function camel(column: string): string {
  return column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * `sport` is optional so the two callers that never had it — the add-player
 * dialog and the import — keep working exactly as they did. When it is given,
 * the pack decides which attributes exist, which values are legal, and where
 * each one is stored, and anything it does not recognise is dropped rather than
 * persisted. That is the same posture the two named fields below already had.
 */
function validProfile(profile: PlayerProfileInput | undefined, sport?: string): ProfileColumns {
  if (profile === undefined) {
    return {};
  }
  const out: ProfileColumns = {};
  if (profile.dateOfBirth !== undefined && deriveAge(profile.dateOfBirth, new Date()) !== null) {
    out.dateOfBirth = profile.dateOfBirth;
  }
  if (profile.battingStyle !== undefined && isBattingStyle(profile.battingStyle)) {
    out.battingStyle = profile.battingStyle;
  }
  if (profile.bowlingStyle !== undefined && isBowlingStyle(profile.bowlingStyle)) {
    out.bowlingStyle = profile.bowlingStyle;
  }
  if (profile.attributes !== undefined && sport !== undefined) {
    const write = splitAttributeWrite(sportPackFor(sport), profile.attributes);
    for (const [column, value] of Object.entries(write.columns)) {
      (out as Record<string, unknown>)[camel(column)] = value;
    }
    if (Object.keys(write.json).length > 0) {
      out.attributes = write.json;
    }
  }
  return out;
}

/**
 * A WITHDRAWAL IS NOT A LIFE SENTENCE.
 *
 * `registrations_competition_person_uq` is a TOTAL unique index on (competition,
 * person), so the second row a returning player needs cannot exist — and every
 * entry path read that refusal as `duplicate`. A player who tapped Withdraw by
 * mistake was then locked out of that season permanently, with the only exit
 * being an organizer noticing and running an explicit `restore`.
 *
 * The fix is the dormant row, not a second one. Core's machine already names
 * exactly one exit from `withdrawn` — `restore` → `submitted` — so a
 * re-registration IS that edge, taken by the player instead of the organizer.
 * The alternative (a partial index exempting withdrawn rows) would let one
 * person hold several registrations in one season, which `myRegistration` and
 * `registrationStats` both assume cannot happen; it would also scatter the
 * player's history across rows, when `timelineOf` keys on the registration id.
 *
 * Returns null when there is nothing to reinstate — no row, or a row in any
 * LIVE state. A live registration still refuses a second one: that refusal is
 * the duplicate rule doing its job, and a rejected registration is the
 * organizer's decision, which re-applying must never quietly overturn.
 */
export async function reinstateWithdrawn(
  db: Writer,
  competitionId: string,
  personId: string,
  fresh: {
    /** The season's pack key — not cricket's four (migration 0047 opened it). */
    role: string;
    // Both callers always pass these, absent or not, so `| undefined` rather
    // than optional (exactOptionalPropertyTypes).
    basePriceBand: string | null | undefined;
    profile: PlayerProfileInput | undefined;
    /** The season's sport, so a REJOIN routes attributes as a first entry does. */
    sport?: string;
    /**
     * The player's own rejoin passes what they typed now (null when their
     * account holds a verified number). Absent — the import — leaves it alone.
     */
    contactPhone?: string | null;
  },
): Promise<{ id: string; number: string } | null> {
  const [existing] = await db
    .select({ id: registrations.id, status: registrations.status })
    .from(registrations)
    .where(
      and(eq(registrations.competitionId, competitionId), eq(registrations.personId, personId)),
    )
    .limit(1);
  if (existing === undefined || existing.status !== "withdrawn") {
    return null;
  }
  // The machine decides, here as everywhere: if `withdrawn --restore-->` is ever
  // removed from core, this stops reinstating rather than inventing an edge.
  const decision = registrationTransition(existing.status, { type: "restore" });
  if (!decision.ok) {
    return null;
  }
  const [updated] = await db
    .update(registrations)
    .set({
      status: decision.next,
      role: fresh.role,
      ...(fresh.basePriceBand !== undefined &&
      fresh.basePriceBand !== null &&
      fresh.basePriceBand !== ""
        ? { basePriceBand: fresh.basePriceBand }
        : {}),
      ...validProfile(fresh.profile, fresh.sport),
      ...(fresh.contactPhone !== undefined ? { contactPhone: fresh.contactPhone } : {}),
      // Back in triage, unreviewed: stale rejection provenance and a stale
      // reviewer would both describe a decision about a different application.
      rejectionReason: null,
      rejectionNote: null,
      reviewedBy: null,
      reviewedAt: null,
    })
    // Re-asserting `withdrawn` in the WHERE makes this a compare-and-set: an
    // organizer restoring the same row between the read and the write wins, and
    // this call reports the duplicate it now truly is.
    .where(and(eq(registrations.id, existing.id), eq(registrations.status, "withdrawn")))
    .returning({ id: registrations.id, number: registrations.registrationNumber });
  return updated ?? null;
}

/**
 * A Person applies to a Competition. Any authenticated person may register while
 * intake is open (they need not be an org member — they are a player, doc 42).
 * Duplicate = same person in the same competition (unique index, invariant) —
 * unless the row on the other side of that index was WITHDRAWN, in which case
 * this is a rejoin and it reinstates.
 */
export async function submitRegistration(
  db: Db,
  competitionId: string,
  orgId: string,
  personId: string,
  role: string,
  basePriceBand?: string,
  profile?: PlayerProfileInput,
  /** Raw `?ref` share source (bounded to an allowlist before it is persisted). */
  source?: string,
  /**
   * The mobile number typed on the registration. Read only for an account with
   * no number while phone codes are off — a mode this function takes from the
   * server's own environment (`phoneCodesOn`), never from its caller.
   */
  typedPhone?: string,
): Promise<SubmitResult> {
  /*
   * THE SEASON DECIDES WHAT A ROLE IS, so the season has to be read first.
   *
   * This checked `isRegistrationRole`, which asks CRICKET — the same
   * cricket-only question the eligibility evaluator was asking one layer up, so
   * a football role was refused twice over and no player could enter a season
   * of any sport but one. The defense-in-depth is right; it was just asking
   * about the wrong sport.
   */
  const [competition] = await db
    .select({ status: competitions.status, sport: competitions.sport })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  if (competition === undefined || competition.status !== "registration_open") {
    return { ok: false, reason: "not_open" };
  }
  /*
   * A PLAYER NEEDS A PHONE, and this is the server-side half of saying so.
   *
   * Email sign-in (0062) lets somebody hold an account with no number. That is
   * fine for an organizer, a team owner or a treasurer — every one of those
   * roles is worked through this website. A PLAYER is different: the whole
   * back half of the product reaches them by SMS and by nothing else. The
   * approval and rejection notices, the auction-day summons, the sold message,
   * the roster export the organizer rings down — all of it is `people.phone`,
   * and `registrationsForNotify` suppresses a null rather than failing, so an
   * email-only player would be entered, approved, auctioned and never told.
   *
   * Refused rather than quietly entered, and refused HERE rather than only in
   * the form, because the form is a suggestion and this is the rule. The
   * account page's attach flow is the way through, and the screen says so.
   *
   * WHILE PHONE CODES ARE OFF (OTP_PROVIDER=none) there is no attach flow — a
   * number cannot be verified — so the founder's ruling applies instead: the
   * number is CONTACT DATA on this registration (`contact_phone`, 0129), for
   * the organizer to ring. It is never written to `people.phone`, never
   * unique, and nothing signs in, matches, merges or texts by it. An account
   * that already holds a verified number keeps using it and stores none.
   */
  const [applicant] = await db
    .select({ phone: people.phone })
    .from(people)
    .where(eq(people.id, personId))
    .limit(1);
  if (applicant === undefined) {
    return { ok: false, reason: "no_phone" };
  }
  let contactPhone: string | null = null;
  if (applicant.phone === null) {
    if (phoneCodesOn()) {
      return { ok: false, reason: "no_phone" };
    }
    const typed = normalizePhone(typedPhone ?? "");
    // The import's own rule for numbers typed to fill a cell (9876543210…).
    if (!typed.ok || looksLikePlaceholderPhone(typed.phone)) {
      // Somebody already in this season hears that, not a complaint about a
      // number their registration never needed again.
      const [live] = await db
        .select({ status: registrations.status })
        .from(registrations)
        .where(
          and(eq(registrations.competitionId, competitionId), eq(registrations.personId, personId)),
        )
        .limit(1);
      return live !== undefined && live.status !== "withdrawn"
        ? { ok: false, reason: "duplicate" }
        : { ok: false, reason: "invalid_contact_phone" };
    }
    contactPhone = typed.phone;
  }
  const pack = sportPackFor(competition.sport);
  // Empty and wrong are different answers — see `evaluateRegistration`.
  if (role.trim() === "" ? pack.roles.required : !isRoleIn(pack, role)) {
    return { ok: false, reason: "invalid_role" };
  }
  const id = newId();
  // Unique (competition_id, person_id) — one registration per player per season.
  const inserted = await writeSurvivingConstraint(db, (tx) =>
    tx.insert(registrations).values({
      id,
      orgId,
      competitionId,
      personId,
      role,
      status: "submitted",
      registrationNumber: registrationNumber(id),
      ...(basePriceBand !== undefined && basePriceBand !== "" ? { basePriceBand } : {}),
      ...validProfile(profile, competition.sport),
      contactPhone,
    }),
  );
  // Insert first, ask questions second: the ordinary case stays one statement,
  // and the extra reads happen only on the collision. writeSurvivingConstraint
  // rolls the failed insert back to its savepoint, so the surrounding tenant
  // transaction is still alive for the reinstatement below.
  let registrationId = id;
  if (!inserted) {
    const reinstated = await reinstateWithdrawn(db, competitionId, personId, {
      role,
      basePriceBand,
      profile,
      sport: competition.sport,
      contactPhone,
    });
    if (reinstated === null) {
      return { ok: false, reason: "duplicate" };
    }
    registrationId = reinstated.id;
  }
  await db.insert(auditLog).values({
    id: newId(),
    actor: personId,
    action: "registration.submitted",
    scopeType: "org",
    scopeId: orgId,
    subject: registrationId,
    meta: {
      competitionId,
      role,
      source: normalizeShareSource(source),
      // The timeline should read apply → withdraw → rejoin, not two identical
      // applications with an unexplained withdrawal between them.
      ...(inserted ? {} : { reinstated: "true" }),
    },
  });
  return { ok: true, registrationId };
}

/**
 * A player the organizer knows by name alone (0104).
 *
 * No phone means no identity to reuse: a fresh person with no phone and no
 * email, owned by this org — nobody can sign in as them, nothing is sent to
 * them, and no other club can ever match them. The name is the club's own, so
 * it goes on the person (there is no account behind it to protect).
 *
 * Without a phone the NAME is how a re-imported sheet finds this player again
 * (`storedForImport`), so a second club-only player with the same name in the
 * same season is refused rather than created.
 */
export async function addClubOnlyPlayer(
  db: Db,
  competitionId: string,
  orgId: string,
  actorId: string,
  player: {
    name: string;
    role: string;
    basePriceBand: string | null;
    profile?: PlayerProfileInput;
  },
  auditSource = "organizer_manual",
): Promise<AddPlayerResult> {
  // Compared in JS with the import's own key, so the two doors agree exactly.
  const clubOnly = await db
    .select({ shown: sql<string | null>`coalesce(${registrations.enteredName}, ${people.name})` })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(and(eq(registrations.competitionId, competitionId), isNotNull(people.clubOrgId)));
  if (clubOnly.some((entry) => nameKey(entry.shown) === nameKey(player.name))) {
    return { ok: false, reason: "duplicate_name" };
  }
  const personId = newId();
  await db
    .insert(people)
    .values({ id: personId, phone: null, name: player.name, clubOrgId: orgId });
  const id = newId();
  await db.insert(registrations).values({
    id,
    orgId,
    competitionId,
    personId,
    role: player.role === "" ? null : player.role,
    status: "submitted",
    registrationNumber: registrationNumber(id),
    ...(player.basePriceBand !== null ? { basePriceBand: player.basePriceBand } : {}),
    ...validProfile(player.profile),
  });
  await db.insert(auditLog).values({
    id: newId(),
    actor: actorId,
    action: "registration.added",
    scopeType: "org",
    scopeId: orgId,
    subject: id,
    meta: { competitionId, role: player.role, source: auditSource, clubOnly: "true" },
  });
  return {
    ok: true,
    registrationId: id,
    number: registrationNumber(id),
    personId,
    personExisted: false,
  };
}

export type AddPlayerResult =
  | { ok: true; registrationId: string; number: string; personId: string; personExisted: boolean }
  /** `duplicate_name`: a club-only player of that name is already in this season. */
  | { ok: false; reason: "duplicate" | "duplicate_name" };

/**
 * An organizer enters a player who did not sign up themselves (parity §3.3).
 * Identity is still the phone (C-24): an existing person is reused, an unknown
 * one becomes an unverified STUB — exactly what the CSV import creates, because
 * this is the same act performed one row at a time. The player lands in
 * `submitted` and passes the same human approval gate (invariant 5); status is
 * only ever moved afterwards by the aggregate, never written here.
 *
 * A player who previously withdrew is REINSTATED rather than refused, exactly as
 * on the self-service path (see `reinstateWithdrawn`); the returned number is
 * then their original one.
 *
 * DA-35 — DELIBERATE: unlike `submitRegistration`, this does NOT refuse when
 * intake is closed, and that asymmetry is the point. Closure closes the PUBLIC
 * door: it stops strangers arriving from a shared link. An organizer entering a
 * player they already agreed to take is not a stranger arriving — it is the
 * organizer exercising the same authority that closed the door. Requiring them
 * to reopen public registration to add one late signing would open the season
 * to everyone with the link. The Registrations tab says so at the point of use.
 */
export async function addPlayerByPhone(
  db: Db,
  competitionId: string,
  orgId: string,
  actorId: string,
  player: {
    name: string;
    /** Null: a club-only player (0104) — see `addClubOnlyPlayer`. */
    phone: string | null;
    /** The season's pack key — not cricket's four (migration 0047 opened it). */
    role: string;
    basePriceBand: string | null;
    profile?: PlayerProfileInput;
  },
): Promise<AddPlayerResult> {
  if (player.phone === null) {
    return addClubOnlyPlayer(db, competitionId, orgId, actorId, player);
  }
  const phone = player.phone;
  const [found] = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(eq(people.phone, phone))
    .limit(1);
  let personId = found?.id;
  const personExisted = personId !== undefined;
  if (personId === undefined) {
    const fresh = newId();
    // onConflictDoNothing, not try/catch: a raised unique violation would abort
    // the surrounding tenant transaction (the savepoint trap).
    const inserted = await db
      .insert(people)
      .values({ id: fresh, phone, name: player.name })
      .onConflictDoNothing({ target: people.phone })
      .returning({ id: people.id });
    personId =
      inserted[0]?.id ??
      (await db.select({ id: people.id }).from(people).where(eq(people.phone, phone)).limit(1))[0]
        ?.id;
    if (personId === undefined) {
      return { ok: false, reason: "duplicate" };
    }
  }
  // An EXISTING account is never renamed from here — not even a nameless stub.
  // The stub may belong to another club's import, or to a real person who has
  // not finished onboarding, and `people.name` is what every other club and the
  // person themselves read (go-live gate P2). The name the organizer typed is
  // this ENTRY's (0075, shown-name.ts): the season shows it, nobody else does.

  const id = newId();
  const created = await writeSurvivingConstraint(db, (tx) =>
    tx.insert(registrations).values({
      id,
      orgId,
      competitionId,
      personId,
      role: player.role === "" ? null : player.role,
      status: "submitted",
      registrationNumber: registrationNumber(id),
      // An account that already existed: the season shows the name the
      // organizer typed instead (0075, shown-name.ts), so adding a phone number
      // is never a way to learn who it belongs to — and a nameless account is
      // named for this season only, never platform-wide.
      ...(found !== undefined ? { enteredName: player.name } : {}),
      ...(player.basePriceBand !== null ? { basePriceBand: player.basePriceBand } : {}),
      ...validProfile(player.profile),
    }),
  );
  // A player the organizer is deliberately entering, who withdrew earlier, is a
  // rejoin here too — the dead end is the same one whichever door you came in
  // through, and the organizer's own act is the least ambiguous version of it.
  let registrationId = id;
  let number = registrationNumber(id);
  if (!created) {
    const reinstated = await reinstateWithdrawn(db, competitionId, personId, {
      role: player.role,
      basePriceBand: player.basePriceBand,
      profile: player.profile,
    });
    if (reinstated === null) {
      return { ok: false, reason: "duplicate" };
    }
    registrationId = reinstated.id;
    number = reinstated.number;
    // The rejoin of a nameless account needs the typed name too — this used to
    // come from writing it onto `people.name`, which is no longer ours to write.
    if (found !== undefined && found.name === null) {
      await db
        .update(registrations)
        .set({ enteredName: player.name })
        .where(
          and(eq(registrations.id, registrationId), sql`${registrations.enteredName} is null`),
        );
    }
  }
  // Subject = the registration, so the player's timeline begins where they
  // entered the competition (the DA-27 lesson from the import path).
  await db.insert(auditLog).values({
    id: newId(),
    actor: actorId,
    action: "registration.added",
    scopeType: "org",
    scopeId: orgId,
    subject: registrationId,
    meta: {
      competitionId,
      role: player.role,
      source: "organizer_manual",
      ...(created ? {} : { reinstated: "true" }),
    },
  });
  return { ok: true, registrationId, number, personId, personExisted };
}

export interface RegistrationRow {
  id: string;
  number: string;
  personId: string;
  name: string | null;
  /**
   * The organizer added this player by phone to an account that already had
   * its own name (0075): `name` is what they typed, and nothing read from the
   * account (photo, profile gender) may be shown or evaluated for this row.
   */
  typedName: boolean;
  /**
   * NULLABLE SINCE 0062 for the rows that predate the rule, never for a new
   * one: `submitRegistration` refuses an account with no number, because SMS
   * is the only channel a season reaches a player on.
   */
  phone: string | null;
  /**
   * The number the player typed on this registration while phone codes were
   * off (0129): NOT VERIFIED, for the organizer to ring, never an identity.
   * Null when the account has a verified number (`phone`).
   */
  contactPhone: string | null;
  /**
   * Added by this club with no real number (0104): no phone, no email, nobody
   * can sign in as them, nothing is sent to them. The sheet offers "Add phone".
   */
  clubOnly: boolean;
  role: string | null;
  status: RegistrationStatus;
  teamId: string | null;
  teamName: string | null;
  /**
   * The hammer price (×100, the season's own unit) when the room sold this
   * player — the room's public record, as the ledger and the squad pages say
   * it. Null before the night, for a pre-signed player, and for an unsold one.
   */
  soldPrice: number | null;
  /**
   * What the organiser typed this player went for at an auction held outside
   * the app (0105, `offline_price`, ×100 in the season's unit). Null = none
   * typed. Only meaningful while results are being typed in.
   */
  handPrice?: number | null;
  // Icon (marquee) player: pre-assigned to their team, excluded from the auction.
  isIcon: boolean;
  // Retained from a prior season: pre-assigned and excluded the same way. The
  // row carried every other mark and not this one, so the dashboard could not
  // show the flag it now lets an organizer set.
  isRetained: boolean;
  // Team captain marker (display + team-sheet ordering).
  isCaptain: boolean;
  /**
   * THE REGISTRATION DESK (0034), which was write-only until now.
   *
   * All four have been importable, validated and stored since the desk columns
   * landed — and rendered on no screen and in no export. A club takes cash at
   * the ground, records it in their sheet, imports it, and then could not
   * answer "who has paid?" from this product at all. They went back to the
   * spreadsheet, which is the thing the import exists to replace.
   */
  feeStatus: FeeStatus;
  /** Integer paise. Null = no amount recorded, which is not zero. */
  feeAmountPaise: number | null;
  feeReference: string | null;
  /** The organizer's own remark — distinct from a rejection's note. */
  note: string | null;
  /**
   * THE KIT BLOCK (0034), and it was write-only for exactly as long as the fee
   * was. The schema comment says what it is for — "only organizers who order
   * jerseys populate it" — so a club imports two hundred names, numbers and
   * sizes precisely to place an order, and the product could not give the list
   * back. They reopened the spreadsheet, which is the thing the import exists
   * to replace.
   *
   * `fatherName` rides here rather than in a "kit" object because it is not
   * kit: Indian registration forms ask for it as an identity check, and it
   * belongs beside the player's own name on the record.
   */
  jerseyName: string | null;
  jerseyNumber: string | null;
  tshirtSize: string | null;
  trouserSize: string | null;
  fatherName: string | null;
  // Surfaced for the IP-4 AuctionReady pool (additive projection field, M-IP4-1).
  basePriceBand: string | null;
  rejectionReason: string | null;
  /**
   * WHAT "OTHER" MEANT — the organizer's own words, and organizer-only.
   *
   * Invariant 6: the player is told a respectful sentence derived from the
   * CATEGORY, never this. It is absent from `myRegistration` on purpose, and a
   * regression test holds it absent.
   */
  rejectionNote: string | null;
  duplicateName: boolean;
  /** When they registered (or were added / imported) — ISO, for "Registered on". */
  createdAt: string;
  // Parity §3.2 profile. photoUrl is DPDP-gated: null unless photo_consent_at is
  // set (render gate, DPDP §5). age is derived from DOB, never stored.
  photoUrl: string | null;
  age: number | null;
  /** ISO `yyyy-mm-dd` as stored — the sheet's date field edits it. Review-gated. */
  dateOfBirth: string | null;
  /** The organizer confirmed this player is 18 or older (0106): a photo of an
   *  unknown age may then show on public pages. A date of birth still decides. */
  adultConfirmed: boolean;
  battingStyle: string | null;
  bowlingStyle: string | null;
  /**
   * The season's OTHER optional detail, in the sport's own words.
   *
   * Already labelled by the pack, so the panel renders a list rather than
   * deciding what a football season calls anything. Empty for cricket, whose
   * two attributes are the named columns above, and empty for a sport whose
   * pack declares none.
   */
  attributes: { key: string; label: string; value: string }[];
  /**
   * The same answers UNLABELLED, keyed by the pack's attribute key — what an
   * editor needs to pre-select a value. Cricket's two live in real columns and
   * every other sport's in `registrations.attributes`; this folds both, so the
   * player sheet edits any sport without knowing where each one is stored.
   */
  attributeValues: Record<string, string>;
}

/** Legacy triage list for the M-IP3-1 competition page (latest first, unpaged). */
export async function registrationsOf(db: Db, competitionId: string): Promise<RegistrationRow[]> {
  const query: RegistrationQuery = { page: 1, pageSize: 100, sort: "recent" };
  const { rows } = await queryRegistrations(db, competitionId, query);
  return rows;
}

/** A person's own registration in a competition (their status page seed, doc 42). */
export async function myRegistration(
  db: Db,
  competitionId: string,
  personId: string,
): Promise<{
  id: string;
  status: RegistrationStatus;
  role: string | null;
  number: string;
  /**
   * DA-35: the reason was captured, shipped to the organizer's browser and
   * rendered nowhere — least of all to the person it was about, who was told
   * to "reach the organizer through whoever shared the link". It is theirs.
   */
  rejectionReason: string | null;
} | null> {
  const [row] = await db
    .select({
      id: registrations.id,
      status: registrations.status,
      role: registrations.role,
      number: registrations.registrationNumber,
      rejectionReason: registrations.rejectionReason,
    })
    .from(registrations)
    .where(
      and(eq(registrations.competitionId, competitionId), eq(registrations.personId, personId)),
    )
    .limit(1);
  return row ?? null;
}

// --- Dashboard: statistics, search/filter/sort/pagination (M-IP3-2) ----------

export interface RegistrationStats {
  total: number;
  submitted: number;
  approved: number;
  rejected: number;
  waitlisted: number;
  withdrawn: number;
  /**
   * DA-35: what auction night will actually contain. Two tabs of one console
   * disagreed — Registrations said "Approved 2" while the Auction tab's
   * readiness gate said "1 approved player(s)" — because an Icon is approved
   * AND excluded from the block. This figure is computed from the same facts
   * the auction filters on, so the two screens can no longer drift apart.
   *
   * THE SAME DRIFT CAME BACK THROUGH THE SECOND PRE-SIGNED MARK. This counted
   * `isIcon` only, exactly as `auction-ready.ts` did, so both were wrong in the
   * same direction and agreed with each other while disagreeing with the
   * poster, the showcase and the career page. Both now read both marks.
   */
  auctionPool: number;
  /**
   * After the auction, what it did with every approved player — the same
   * reading as the desk's status column and the `outcome` filter.
   */
  outcomes: Record<RegistrationOutcome, number>;
  /** Approved icons — pre-signed, never on the block. */
  icons: number;
  /** Approved captains who are not also icons — picked before the night, never on the block. */
  captains: number;
  /** Approved retained players — pre-signed from a prior season, never on the block. */
  retained: number;
  /**
   * Approved icons with no team. An icon is only counted into a squad when
   * `registrations.team_id = paddle.team_id`, so a teamless icon is in NO
   * auction and NO squad — a player the product has quietly disappeared. The
   * screen warns; the aggregate constraint itself is not ours to change.
   */
  iconsWithoutTeam: number;
  /** The same disappearance, reached by the other marks. */
  captainsWithoutTeam: number;
  retainedWithoutTeam: number;
  /**
   * THE DESK'S OWN ARITHMETIC, over every registration that is not withdrawn.
   *
   * Counted across all live statuses rather than approved only: a club takes
   * the entry fee when somebody signs up, long before triage decides anything,
   * so "who has paid?" and "who is approved?" are different questions and
   * answering the first with the second's rows would under-report the money.
   *
   * A withdrawn registration is excluded — they left, and a fee they paid is a
   * refund question, not an outstanding one.
   */
  fees: { pending: number; paid: number; waived: number; refunded: number };
  /**
   * Paise actually collected — the sum of `fee_amount_paise` over rows marked
   * paid. Null amounts contribute nothing, because "no amount recorded" is not
   * zero and a desk that logged a payment without its size should not have that
   * read back as free.
   */
  feeCollectedPaise: number;
  /**
   * The auction pool by playing role, largest first — the same rows
   * `auctionPool` counts, so the bar and the figure always add up. The role is
   * the pack's key (null when a player gave none).
   */
  poolByRole: { role: string | null; count: number }[];
}

export async function registrationStats(db: Db, competitionId: string): Promise<RegistrationStats> {
  const rows = await db
    .select({
      status: registrations.status,
      isIcon: registrations.isIcon,
      isCaptain: registrations.isCaptain,
      isRetained: registrations.isRetained,
      role: registrations.role,
      hasTeam: sql<boolean>`${registrations.teamId} is not null`,
      feeStatus: registrations.feeStatus,
      /*
       * Summed inside the group so a null amount contributes nothing rather
       * than turning the whole total null, which `sum()` would do.
       *
       * `::double precision` is the idiom every other money sum here uses, and
       * it is exact for this: paise are integers, and a double holds those
       * without loss to 2^53 — about ninety trillion rupees. C-7's ban on
       * floats is about ARITHMETIC on money, which this is not; it is a
       * read-only total for a tile.
       */
      feePaise: sql<number>`coalesce(sum(${registrations.feeAmountPaise}), 0)::double precision`,
      count: sql<number>`count(*)::int`,
    })
    .from(registrations)
    .where(eq(registrations.competitionId, competitionId))
    .groupBy(
      registrations.status,
      registrations.isIcon,
      registrations.isCaptain,
      registrations.isRetained,
      registrations.feeStatus,
      registrations.role,
      sql`${registrations.teamId} is not null`,
    );
  const stats: RegistrationStats = {
    total: 0,
    submitted: 0,
    approved: 0,
    rejected: 0,
    waitlisted: 0,
    withdrawn: 0,
    auctionPool: 0,
    outcomes: { sold: 0, presigned: 0, unsold: 0 },
    icons: 0,
    captains: 0,
    retained: 0,
    iconsWithoutTeam: 0,
    captainsWithoutTeam: 0,
    retainedWithoutTeam: 0,
    fees: { pending: 0, paid: 0, waived: 0, refunded: 0 },
    feeCollectedPaise: 0,
    poolByRole: [],
  };
  const pool = new Map<string | null, number>();
  for (const row of rows) {
    // Registrations are created in "submitted"; "draft" is a machine-only state
    // that is never persisted here, so it is not a counted bucket.
    if (row.status !== "draft") {
      stats[row.status] += row.count;
    }
    stats.total += row.count;
    // The desk counts everyone still in the season, whatever triage has decided
    // about them — see `fees`.
    if (row.status !== "withdrawn" && row.status !== "draft") {
      stats.fees[row.feeStatus] += row.count;
      if (row.feeStatus === "paid") {
        stats.feeCollectedPaise += row.feePaise;
      }
    }
    if (row.status === "approved") {
      const outcome: RegistrationOutcome =
        row.isIcon || row.isCaptain || row.isRetained
          ? "presigned"
          : row.hasTeam
            ? "sold"
            : "unsold";
      stats.outcomes[outcome] += row.count;
      // Icon, then Captain, then Retained where a player carries more than one
      // (`preSignedKind`) — the precedence `outcomeOf` and the
      // orphan warning already use — one row must not be counted twice, and
      // `auctionPool` is the figure that has to match the auction exactly.
      if (row.isIcon) {
        stats.icons += row.count;
        if (!row.hasTeam) {
          stats.iconsWithoutTeam += row.count;
        }
      } else if (row.isCaptain) {
        stats.captains += row.count;
        if (!row.hasTeam) {
          stats.captainsWithoutTeam += row.count;
        }
      } else if (row.isRetained) {
        stats.retained += row.count;
        if (!row.hasTeam) {
          stats.retainedWithoutTeam += row.count;
        }
      } else {
        stats.auctionPool += row.count;
        pool.set(row.role, (pool.get(row.role) ?? 0) + row.count);
      }
    }
  }
  stats.poolByRole = [...pool.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count);
  return stats;
}

export type RegistrationSort = "recent" | "oldest" | "name" | "number" | "status";

/**
 * What the auction did with an approved player: bought on the night, signed
 * before it (icon, captain, retained), or left without a team.
 */
export type RegistrationOutcome = "sold" | "presigned" | "unsold";

export const REGISTRATION_OUTCOMES: readonly RegistrationOutcome[] = [
  "sold",
  "presigned",
  "unsold",
];

export interface RegistrationQuery {
  search?: string;
  status?: RegistrationStatus;
  /** After the auction: sold, pre-signed or unsold (implies approved). */
  outcome?: RegistrationOutcome;
  /** Narrow to one fee state — the desk's own question, "who has not paid?". */
  fee?: FeeStatus;
  teamId?: string;
  /** Narrow to one playing role (the pack's key). */
  role?: string;
  /**
   * Players still missing a detail the organizer fills in after an import —
   * the "fix it later" list: no photo, no phone (club-only, 0104), or no role.
   */
  missing?: RegistrationMissing;
  /** Exactly one registration — the player sheet opened from a team roster. */
  registrationId?: string;
  sort?: RegistrationSort;
  page: number;
  pageSize: number;
}

export const REGISTRATION_MISSING = ["photo", "phone", "role"] as const;
export type RegistrationMissing = (typeof REGISTRATION_MISSING)[number];

export interface RegistrationPage {
  rows: RegistrationRow[];
  total: number; // rows matching the filter (for pagination)
  page: number;
  pageSize: number;
}

const SORTS: Record<RegistrationSort, SQL[]> = {
  recent: [desc(registrations.createdAt), asc(registrations.id)],
  oldest: [asc(registrations.createdAt), asc(registrations.id)],
  name: [asc(shownName), asc(registrations.id)],
  number: [asc(registrations.registrationNumber), asc(registrations.id)],
  status: [asc(registrations.status), asc(registrations.registrationNumber)],
};

/**
 * The dashboard's filter as SQL — shared by the page query and by an export of
 * "what's on screen now", so the file and the table cannot disagree about who
 * matched. Every clause assumes `people` and `teams` are joined.
 */
function registrationFilters(
  competitionId: string,
  query: Omit<RegistrationQuery, "page" | "pageSize" | "sort">,
): SQL[] {
  const filters: SQL[] = [eq(registrations.competitionId, competitionId)];
  if (query.status !== undefined) {
    filters.push(eq(registrations.status, query.status));
  }
  if (query.fee !== undefined) {
    filters.push(eq(registrations.feeStatus, query.fee));
  }
  if (query.outcome !== undefined) {
    // The desk's own reading of a row (dashboard-panel's status column):
    // pre-signed wins over a team, a team without a mark was bought.
    const preSigned = or(
      eq(registrations.isIcon, true),
      eq(registrations.isCaptain, true),
      eq(registrations.isRetained, true),
    );
    filters.push(eq(registrations.status, "approved"));
    filters.push(
      query.outcome === "presigned"
        ? (preSigned ?? sql`false`)
        : query.outcome === "sold"
          ? (and(isNotNull(registrations.teamId), not(preSigned ?? sql`false`)) ?? sql`false`)
          : (and(isNull(registrations.teamId), not(preSigned ?? sql`false`)) ?? sql`false`),
    );
  }
  if (query.teamId !== undefined && query.teamId !== "") {
    filters.push(eq(registrations.teamId, query.teamId));
  }
  if (query.role !== undefined && query.role !== "") {
    filters.push(eq(registrations.role, query.role));
  }
  if (query.registrationId !== undefined) {
    filters.push(eq(registrations.id, query.registrationId));
  }
  if (query.missing === "photo") {
    // The same render gate the row applies: a photo without consent is not shown.
    filters.push(or(isNull(shownPhotoKey), isNull(shownPhotoConsentAt)) ?? sql`false`);
  } else if (query.missing === "phone") {
    // A number typed on the registration (0129) is a way to reach them.
    filters.push(and(isNull(people.phone), isNull(registrations.contactPhone)) ?? sql`false`);
  } else if (query.missing === "role") {
    filters.push(or(isNull(registrations.role), eq(registrations.role, "")) ?? sql`false`);
  }
  const term = query.search?.trim();
  if (term !== undefined && term !== "") {
    const like = containsPattern(term);
    const clause = or(
      ilike(shownName, like),
      ilike(people.phone, like),
      ilike(registrations.contactPhone, like),
      ilike(registrations.registrationNumber, like),
      ilike(teams.name, like),
    );
    if (clause !== undefined) {
      filters.push(clause);
    }
  }
  return filters;
}

/**
 * Deterministic server-driven query. Search matches name / phone / registration
 * number / team name (exact-ish `ILIKE`, no fuzzy). Every sort has a stable
 * tiebreak on id so pagination never drops or repeats a row.
 */
export async function queryRegistrations(
  db: Db,
  competitionId: string,
  query: RegistrationQuery,
): Promise<RegistrationPage> {
  const filters = registrationFilters(competitionId, query);
  const where = and(...filters);

  const pageSize = Math.min(Math.max(query.pageSize, 1), 100);
  const page = Math.max(query.page, 1);
  const order = SORTS[query.sort ?? "recent"];

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .leftJoin(teams, eq(teams.id, registrations.teamId))
    .where(where);
  const total = countRow?.count ?? 0;

  const raw = await db
    .select({
      id: registrations.id,
      number: registrations.registrationNumber,
      personId: registrations.personId,
      name: shownName,
      typedName: sql<boolean>`${registrations.enteredName} is not null`,
      phone: people.phone,
      contactPhone: registrations.contactPhone,
      clubOnly: sql<boolean>`${people.clubOrgId} is not null`,
      role: registrations.role,
      status: registrations.status,
      teamId: registrations.teamId,
      teamName: teams.name,
      handPrice: registrations.offlinePrice,
      // The desk said "Sold" and nothing else (census 12): the price is one
      // lookup away, on the season's one non-abandoned auction.
      soldPrice: sql<number | null>`(
        select ${lots.soldPrice}::float8 from ${lots}
        inner join ${auctions} on ${auctions.id} = ${lots.auctionId}
        where ${lots.registrationId} = ${registrations.id}
          and ${lots.status} = 'sold'
          and ${auctions.status} <> 'abandoned'
          and ${auctions.kind} = 'real'
        limit 1
      )`,
      isIcon: registrations.isIcon,
      isRetained: registrations.isRetained,
      isCaptain: registrations.isCaptain,
      feeStatus: registrations.feeStatus,
      feeAmountPaise: registrations.feeAmountPaise,
      feeReference: registrations.feeReference,
      note: registrations.note,
      jerseyName: registrations.jerseyName,
      jerseyNumber: registrations.jerseyNumber,
      tshirtSize: registrations.tshirtSize,
      trouserSize: registrations.trouserSize,
      fatherName: registrations.fatherName,
      basePriceBand: registrations.basePriceBand,
      rejectionReason: registrations.rejectionReason,
      rejectionNote: registrations.rejectionNote,
      photoKey: shownPhotoKey,
      photoConsentAt: shownPhotoConsentAt,
      dateOfBirth: registrations.dateOfBirth,
      battingStyle: registrations.battingStyle,
      bowlingStyle: registrations.bowlingStyle,
      attributes: registrations.attributes,
      createdAt: registrations.createdAt,
      adultConfirmedAt: registrations.adultConfirmedAt,
    })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .leftJoin(teams, eq(teams.id, registrations.teamId))
    .where(where)
    .orderBy(...order)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const dupKeys = await duplicateNameKeys(db, competitionId);
  // One row, once per page, to label the season's own attributes. Cheaper and
  // clearer than joining `competitions` onto every registration for a value
  // that is the same for all of them.
  const [season] = await db
    .select({ sport: competitions.sport })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  const sport = season?.sport ?? DEFAULT_SPORT_KEY;
  const now = new Date();
  const rows: RegistrationRow[] = raw.map(
    ({ photoKey, photoConsentAt, attributes, createdAt, adultConfirmedAt, ...r }) => ({
      ...r,
      adultConfirmed: adultConfirmedAt !== null,
      createdAt: createdAt.toISOString(),
      dateOfBirth: r.dateOfBirth,
      duplicateName: dupKeys.has(nameKey(r.name)),
      // DPDP §5 render gate: a stored photo only surfaces with recorded consent.
      photoUrl: photoConsentAt !== null && photoKey !== null ? storage.readUrl(photoKey) : null,
      age: deriveAge(r.dateOfBirth, now),
      // Labelled HERE, by the season's pack, so no client has to know what a
      // football attribute key means. Values the pack cannot explain are
      // dropped rather than printed raw — see `describeAttributes`.
      attributes: describeAttributes(sport, (attributes ?? {}) as Record<string, unknown>),
      attributeValues: attributeValuesOf(sport, r, (attributes ?? {}) as Record<string, unknown>),
    }),
  );
  return { rows, total, page, pageSize };
}

/** See `RegistrationRow.attributeValues`. */
function attributeValuesOf(
  sport: string,
  columns: { battingStyle: string | null; bowlingStyle: string | null },
  stored: Record<string, unknown>,
): Record<string, string> {
  const byColumn: Record<string, string | null> = {
    batting_style: columns.battingStyle,
    bowling_style: columns.bowlingStyle,
  };
  const out: Record<string, string> = {};
  for (const attribute of sportPackFor(sport).attributes) {
    const value =
      attribute.storage.kind === "column"
        ? byColumn[attribute.storage.column]
        : stored[attribute.key];
    if (typeof value === "string" && value !== "") {
      out[attribute.key] = value;
    }
  }
  return out;
}

/** One registration as the dashboard reads it, or null if it is not in this season. */
export async function registrationRowById(
  db: Db,
  competitionId: string,
  registrationId: string,
): Promise<RegistrationRow | null> {
  const { rows } = await queryRegistrations(db, competitionId, {
    registrationId,
    page: 1,
    pageSize: 1,
  });
  return rows[0] ?? null;
}

/**
 * Every registration as a photo-match target (bulk photo import). The full,
 * unpaged set on purpose: filename matching must see the whole competition or
 * "matches more than one player" would depend on which page was open. Name,
 * number and phone only — the matcher runs client-side and none of this leaves
 * the review-gated dashboard.
 */
export async function photoTargetsOf(db: Db, competitionId: string): Promise<PhotoTarget[]> {
  const rows = await db
    .select({
      registrationId: registrations.id,
      number: registrations.registrationNumber,
      name: shownName,
      phone: people.phone,
      // A typed-name row (0075) never reports the account's photo — "already
      // has a photo" would itself say something about who the number is.
      photoUrl: shownPhotoKey,
      photoConsentAt: shownPhotoConsentAt,
      // The exact key for "get photos from Google Drive" (0092).
      driveId: registrations.photoDriveId,
    })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(eq(registrations.competitionId, competitionId))
    .orderBy(asc(registrations.registrationNumber));
  return rows.map(({ photoUrl, photoConsentAt, ...row }) => ({
    ...row,
    hasPhoto: photoUrl !== null && photoConsentAt !== null,
  }));
}

/**
 * DA-35: what a signed-OUT visitor may be shown about a registration link.
 * The link was a login wall that never named the tournament — a stranger was
 * asked to prove their phone number before being told what for. This is the
 * "what for": the season, when it is, and where. Public seasons only; a private
 * season's very name is not a stranger's to read.
 */
export async function publicRegistrationFacts(
  db: Db,
  slug: string,
): Promise<{
  name: string;
  status: string;
  entryCategory: "open" | "men" | "women" | "mixed";
  location: string | null;
  startsOn: string | null;
  endsOn: string | null;
} | null> {
  const [row] = await db
    .select({
      name: competitions.name,
      status: competitions.status,
      entryCategory: competitions.entryCategory,
      location: competitions.location,
      startsOn: competitions.startsOn,
      endsOn: competitions.endsOn,
    })
    .from(competitions)
    .where(and(eq(competitions.slug, slug), eq(competitions.visibility, "public")))
    .limit(1);
  return row ?? null;
}

export interface KitSizeCount {
  /** The size as the club wrote it, trimmed and upper-cased for grouping. */
  size: string;
  count: number;
}

export interface KitSummary {
  tshirt: KitSizeCount[];
  trouser: KitSizeCount[];
  /** Approved players with no size recorded — the ones still to chase. */
  missing: number;
}

/**
 * WHAT TO ORDER, which is the only question this block was collected to answer.
 *
 * A club imports two hundred sizes to place a kit order, and an order is
 * counts: forty large, twelve extra-large. The rows held it and nothing added
 * them up, so the organizer exported to Excel and wrote a pivot table — for a
 * sum the product could have done.
 *
 * GROUPED ON A NORMALIZED KEY, and honestly. Sizes are free text, so a file
 * can hold "L", "l" and " L " for one size; those are folded together because
 * they are plainly one answer. "Large" is NOT folded into "L" — it might be,
 * but guessing which spellings mean the same size is how an order comes back
 * wrong, and a club that sees both listed knows to tidy their sheet before
 * they ring the supplier. The value mapper on the import is the place to fix
 * that properly.
 *
 * APPROVED ONLY. A kit order is placed for the players who are in, and counting
 * declined applicants would buy shirts for people who are not coming.
 */
export async function kitSummary(db: Db, competitionId: string): Promise<KitSummary> {
  const rows = await db
    .select({
      tshirt: registrations.tshirtSize,
      trouser: registrations.trouserSize,
      count: sql<number>`count(*)::int`,
    })
    .from(registrations)
    .where(
      and(eq(registrations.competitionId, competitionId), eq(registrations.status, "approved")),
    )
    .groupBy(registrations.tshirtSize, registrations.trouserSize);

  const tally = new Map<string, Map<string, number>>([
    ["tshirt", new Map()],
    ["trouser", new Map()],
  ]);
  let missing = 0;
  for (const row of rows) {
    const shirt = (row.tshirt ?? "").trim().toUpperCase();
    const trouser = (row.trouser ?? "").trim().toUpperCase();
    if (shirt === "" && trouser === "") {
      missing += row.count;
    }
    for (const [key, value] of [
      ["tshirt", shirt],
      ["trouser", trouser],
    ] as const) {
      if (value !== "") {
        const bucket = tally.get(key) as Map<string, number>;
        bucket.set(value, (bucket.get(value) ?? 0) + row.count);
      }
    }
  }
  // Biggest order first, then alphabetically so two equal sizes do not swap
  // places between two reads of the same season.
  const ordered = (key: string): KitSizeCount[] =>
    [...(tally.get(key) as Map<string, number>).entries()]
      .map(([size, count]) => ({ size, count }))
      .sort((a, b) => b.count - a.count || a.size.localeCompare(b.size));
  return { tshirt: ordered("tshirt"), trouser: ordered("trouser"), missing };
}

export interface OrphanPreSigned {
  id: string;
  number: string;
  name: string | null;
  /** Which mark took them out of the pool — the warning has to say which. */
  kind: PreSignedKind;
}

/**
 * Approved players who are pre-signed to nobody — named, so the warning can be
 * acted on rather than merely counted. Review-gated by the caller (these are
 * applicant names).
 *
 * COVERS RETENTION TOO, and used to cover only icons. A pre-signed player with
 * no team disappears twice over: `auctionReady` drops them from the pool and
 * `preSignedPlayers` discards null-team rows, so they are in no auction and in
 * no squad — an approved player the season has silently lost. That is true of a
 * teamless retained player in precisely the way it is true of a teamless icon,
 * and while `is_retained` had no writer it could only be reached by hand-written
 * SQL. It has a writer now, so one click can create the state, and one click
 * creating a state the product does not mention is the shape of the original
 * defect this warning was added for.
 */
export async function orphanPreSigned(db: Db, competitionId: string): Promise<OrphanPreSigned[]> {
  const rows = await db
    .select({
      id: registrations.id,
      number: registrations.registrationNumber,
      // The season's shown name (0075): an organizer who typed a name for an
      // existing account must not be shown the account's own name here.
      name: shownName,
      isIcon: registrations.isIcon,
      isCaptain: registrations.isCaptain,
      isRetained: registrations.isRetained,
    })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(
      and(
        eq(registrations.competitionId, competitionId),
        eq(registrations.status, "approved"),
        preSignedSql,
        sql`${registrations.teamId} is null`,
      ),
    )
    .orderBy(asc(registrations.registrationNumber));
  // One word per player, by the precedence every surface shares — one player
  // must not be described two different ways by two surfaces reading one row.
  return rows.map(({ isIcon, isCaptain, isRetained, ...rest }) => ({
    ...rest,
    kind: preSignedKind({ isIcon, isCaptain, isRetained }) ?? "icon",
  }));
}

/** Name keys that appear on >1 registration in this competition (dup/conflict flag). */
export async function duplicateNameKeys(db: Db, competitionId: string): Promise<Set<string>> {
  const rows = await db
    // The SHOWN name (0075): comparing account names would let a duplicate flag
    // reveal what a typed-name row's account is really called.
    .select({ key: sql<string>`lower(btrim(regexp_replace(${shownName}, '\\s+', ' ', 'g')))` })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(and(eq(registrations.competitionId, competitionId), sql`${shownName} is not null`))
    .groupBy(sql`1`)
    .having(sql`count(*) > 1`);
  return new Set(rows.map((r) => r.key));
}

export interface TimelineEntry {
  action: string;
  at: Date;
  meta: unknown;
  /**
   * DA-35: the timeline read "IMPORTED · APPROVE · MARKS_SET" and named nobody,
   * while `audit_log.actor` held the answer the whole time. An audit trail that
   * cannot say who is a log, not a trail.
   */
  actorName: string | null;
}

/**
 * A registration's audit timeline (transitions + notes), oldest→newest.
 *
 * Object-level scoping (PRR P1-1): filtering on `auditLog.subject` alone trusts
 * a caller-supplied id, so under an RLS-inert misconfiguration an organizer of
 * competition A could read competition B's registration timeline by passing its
 * id. The INNER join to `registrations` scoped by `competitionId` is the
 * app-layer boundary that does not depend on RLS being live: a foreign id
 * matches no row and yields an empty timeline.
 */
export async function timelineOf(
  db: Db,
  registrationId: string,
  competitionId: string,
): Promise<TimelineEntry[]> {
  return (
    db
      .select({
        action: auditLog.action,
        at: auditLog.at,
        meta: auditLog.meta,
        actorName: people.name,
      })
      .from(auditLog)
      // INNER join: the entry is returned only when its subject is a
      // registration in THIS competition — the ownership check.
      .innerJoin(
        registrations,
        and(eq(registrations.id, auditLog.subject), eq(registrations.competitionId, competitionId)),
      )
      // LEFT join: a system actor (import runner, engine) has no people row, and
      // an entry with no name must still appear.
      .leftJoin(people, eq(people.id, auditLog.actor))
      .where(eq(auditLog.subject, registrationId))
      .orderBy(asc(auditLog.at))
  );
}

/**
 * Deterministic CSV export — stable order (by registration number), competition-
 * scoped by the caller's capability + tenant resolution (no cross-tenant leakage).
 */
export interface RegistrationExportOptions {
  /** Narrow to one squad — the Teams tab's per-team export (DA-34). */
  teamId?: string;
  /** Column keys from `lib/export-columns.ts`; omitted = the historical file. */
  columns?: readonly string[];
  /** Which people — see `ExportRows`. Omitted = everyone. */
  rows?: ExportRows;
  /** The dashboard's filter, for `rows: "view"`. */
  view?: Omit<RegistrationQuery, "page" | "pageSize" | "sort" | "registrationId">;
}

export async function exportRegistrationsCsv(
  db: Db,
  competitionId: string,
  options: RegistrationExportOptions = {},
): Promise<{ csv: string; rowCount: number }> {
  const [season] = await db
    .select({ sport: competitions.sport })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  const pack = sportPackFor(season?.sport ?? DEFAULT_SPORT_KEY);
  const columns = resolveExportColumns(options.columns, pack.attributes);

  const filters: SQL[] =
    options.rows === "view"
      ? registrationFilters(competitionId, options.view ?? {})
      : [eq(registrations.competitionId, competitionId)];
  if (options.teamId !== undefined) {
    filters.push(eq(registrations.teamId, options.teamId));
  }
  if (options.rows === "approved" || options.rows === "pool") {
    filters.push(eq(registrations.status, "approved"));
  }
  if (options.rows === "pool") {
    // The same rule `auctionReady` applies: approved and not pre-signed.
    filters.push(sql`not ${preSignedSql}`);
  }

  const rows = await db
    .select({
      number: registrations.registrationNumber,
      // The season's shown name (0075). This read `people.name`, so an export
      // named the ACCOUNT behind a phone number the organizer had typed a
      // different name for — the one read the entered-name fix missed.
      name: shownName,
      phone: people.phone,
      contactPhone: registrations.contactPhone,
      role: registrations.role,
      band: registrations.basePriceBand,
      dateOfBirth: registrations.dateOfBirth,
      battingStyle: registrations.battingStyle,
      bowlingStyle: registrations.bowlingStyle,
      attributes: registrations.attributes,
      status: registrations.status,
      team: teams.name,
      isIcon: registrations.isIcon,
      isCaptain: registrations.isCaptain,
      isRetained: registrations.isRetained,
      feeStatus: registrations.feeStatus,
      feeAmountPaise: registrations.feeAmountPaise,
      feeReference: registrations.feeReference,
      jerseyName: registrations.jerseyName,
      jerseyNumber: registrations.jerseyNumber,
      tshirtSize: registrations.tshirtSize,
      trouserSize: registrations.trouserSize,
      note: registrations.note,
    })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .leftJoin(teams, eq(teams.id, registrations.teamId))
    .where(and(...filters))
    .orderBy(asc(registrations.registrationNumber), asc(registrations.id));
  /*
   * THE EXPORT ROUND-TRIPS THROUGH THE IMPORT, which it did not.
   *
   * `team` was already here and the import could not read it, so an organizer
   * who exported a roster, corrected a phone number in Excel and imported it
   * back lost every squad affiliation in the file they had just been given. The
   * import understands all of these columns now, and the header names it
   * writes are the canonical ones, so a re-import needs no mapping step at all
   * — whichever subset the organizer chose.
   *
   * Yes/no rather than true/false because a person reads this in Excel, and
   * `parseCsvFlag` takes either.
   *
   * `father_name` is deliberately NOT a column. It is an identity check on an
   * entry form, not kit, and this file is handed to suppliers; a list of
   * players' fathers has no business on it. It renders on the record instead,
   * where the organizer already sees the phone number.
   */
  const yesNo = (value: boolean): string => (value ? "yes" : "no");
  const now = new Date();
  type ExportRow = (typeof rows)[number];
  const cell = (row: ExportRow, key: string): string => {
    switch (key) {
      case "registration_number":
        return row.number;
      case "name":
        return row.name ?? "";
      case "phone":
        // Blank rather than "null" in a spreadsheet cell: an export is read by
        // a person, and an email-anchored player (0062) simply has no number.
        // A number typed on the registration (0129) is marked as unverified,
        // in the cell itself: the header stays byte-for-byte, and a re-import
        // refuses the marked cell rather than turning it into an account.
        return (
          row.phone ??
          (row.contactPhone === null ? "" : `${row.contactPhone}${UNVERIFIED_PHONE_SUFFIX}`)
        );
      case "role":
        return row.role ?? "";
      case "base_price_band":
        return row.band ?? "";
      case "age": {
        const age = deriveAge(row.dateOfBirth, now);
        return age === null ? "" : String(age);
      }
      case "date_of_birth":
        return row.dateOfBirth ?? "";
      case "status":
        return row.status;
      case "team":
        return row.team ?? "";
      case "is_icon":
        return yesNo(row.isIcon);
      case "is_captain":
        return yesNo(row.isCaptain);
      case "is_retained":
        return yesNo(row.isRetained);
      case "fee_status":
        return row.feeStatus;
      case "fee_amount":
        // RUPEES, because the import reads rupees and a round-trip has to
        // close. Blank rather than 0 for an unrecorded amount: they are
        // different facts and writing zero would say the fee was free.
        return row.feeAmountPaise === null ? "" : String(row.feeAmountPaise / 100);
      case "fee_reference":
        return row.feeReference ?? "";
      case "jersey_name":
        return row.jerseyName ?? "";
      case "jersey_number":
        return row.jerseyNumber ?? "";
      case "tshirt_size":
        return row.tshirtSize ?? "";
      case "trouser_size":
        return row.trouserSize ?? "";
      case "note":
        return row.note ?? "";
      default:
        return (
          attributeValuesOf(pack.key, row, (row.attributes ?? {}) as Record<string, unknown>)[
            key
          ] ?? ""
        );
    }
  };
  return {
    csv: toCsv(
      columns.map((column) => column.key),
      rows.map((row) => columns.map((column) => cell(row, column.key))),
    ),
    rowCount: rows.length,
  };
}

/**
 * Record that registrant data LEFT the system. An export is the one read on this
 * screen that produces a durable artefact — hundreds of civilians' names and
 * phone numbers in a file — and it was the only one that wrote no evidence. Who
 * took it, when, how many rows and which squad now sit on the same append-only
 * ledger as every triage decision (DPDP accountability, §8).
 */
export async function recordRegistrationExport(
  db: Db,
  orgId: string,
  competitionId: string,
  actorId: string,
  detail: { rowCount: number; teamId?: string; filename: string },
): Promise<void> {
  await db.insert(auditLog).values({
    id: newId(),
    actor: actorId,
    action: "registration.exported",
    scopeType: "org",
    scopeId: orgId,
    // Subject is the competition: the export is an act on the whole intake,
    // not on any one registration, so it must not land in a player's timeline.
    subject: competitionId,
    meta: {
      rowCount: String(detail.rowCount),
      filename: detail.filename,
      ...(detail.teamId !== undefined ? { teamId: detail.teamId } : {}),
    },
  });
}

/** Bulk existence check for a set of ids in a competition (aggregate helper). */
export async function registrationStatuses(
  db: Db,
  competitionId: string,
  ids: readonly string[],
): Promise<{ id: string; status: RegistrationStatus }[]> {
  if (ids.length === 0) {
    return [];
  }
  return db
    .select({ id: registrations.id, status: registrations.status })
    .from(registrations)
    .where(
      and(
        eq(registrations.competitionId, competitionId),
        inArray(registrations.id, ids as string[]),
      ),
    );
}
