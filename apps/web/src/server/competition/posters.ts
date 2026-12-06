import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  DEFAULT_TEAM_BADGE,
  isNoPhotoStyle,
  isTeamBadge,
  type NoPhotoStyle,
  type TeamBadge,
} from "@desiauction/ui";
import {
  DEFAULT_AUCTION_CONFIG,
  isValidMediaKey,
  mayPublishPhoto,
  MAX_IMAGE_BYTES,
  slugifyName,
  TOP_BUY_COUNTS,
  type AuctionConfig,
  type MoneyUnit,
  type PlayerPosterInput,
  type ResultPosterInput,
  type PosterKind,
  type PosterSize,
  type PosterTheme,
  type SeasonPosterInput,
  type SeasonStage,
  type SeasonSquadInput,
  type TeamPosterInput,
  type TeamPosterMember,
  type TopBuyCount,
  type TopBuysPosterInput,
  seasonTeamColours,
} from "@desiauction/core";
import { isRealAuction } from "@desiauction/auction";
import {
  auctions,
  auditLog,
  competitions,
  fixtures,
  fixtureResults,
  matches,
  matchEvents,
  matchAwards,
  lots,
  newId,
  paddles,
  people,
  registrations,
  teams,
  withTenantDb,
  type Db,
} from "@desiauction/db";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { env } from "../../env";
import { currentSession } from "../auth/actions";
import { dbHandle, systemDb } from "../db";
import { storage } from "../media";
import { posterShowsAddress } from "../entitlements";
import { canCompetition } from "./authz";
import { competitionForRegistration, resolveCompetition } from "./competitions";
import { isPreSigned, preSignedKind } from "../../lib/pre-signed";
import { preSignedSql } from "./pre-signed";
import { marksOf, outcomeOf } from "./poster-outcome";
import { ownTeamsIn, ownedTeamIdsOn } from "./team-ownership";
import { shownName, shownPhotoConsentAt, shownPhotoKey } from "./shown-name";
import { deriveResult, publicLiveState, replayMatch } from "@desiauction/core/scoring";
import { matchAgeDate, scoringNames } from "../scoring/live-state";
import { persistedMatchEvent } from "../scoring/persisted-event";
import { resultDetailsFor } from "../scoring/result-details";

/**
 * THE POSTER'S SERVER SIDE — the gate, the join, and the evidence.
 *
 * A poster is a durable file of a civilian's face, name and price. This codebase
 * has already had this argument once and settled it: two anonymous "Download
 * CSV" buttons were DELETED from the public showcase because a public page has
 * no actor to name in an audit row (see `c/[slug]/showcase-grid.tsx`, and
 * `recordRegistrationExport` in `registrations.ts` for the rule it cites —
 * "an export is the one read that produces a durable artefact, and it was the
 * only one that wrote no evidence").
 *
 * A poster is exactly that read. So it lives behind the SAME three gates as the
 * registrant CSV — a session, org membership, and `registration.review` — and
 * writes the same kind of row before the bytes are rendered. The capability is
 * not a new one: `registration.review` is already the permission to take
 * registrant personal data out of the system in a portable form, and a poster
 * is that with better typography.
 */

export interface PosterRefusal {
  readonly ok: false;
  readonly status: number;
  readonly message: string;
}

export interface PosterSource<T> {
  readonly ok: true;
  readonly input: T;
  /** Tier-gated: the free tier's footer carries the `desiauction.in` line, paid passes do not. */
  readonly showBranding: boolean;
  /** Filename used when the caller asked for a download. */
  readonly filename: string;
  /**
   * The public page the poster's QR code opens, or null when there is none to
   * open — a season that is not published. A code that lands on a 404 is worse
   * than no code.
   */
  readonly shareUrl?: string | null;
  /** How the season draws a player with no photo (0107). */
  readonly noPhoto: NoPhotoStyle;
  /** How a team with no logo is drawn (0111): the shield or initials. */
  readonly teamBadge: TeamBadge;
}

export type PosterResult<T> = PosterSource<T> | PosterRefusal;

interface PosterRequest {
  readonly theme: PosterTheme;
  readonly size: PosterSize;
  /** Whether the money was drawn — a fact about the artefact, so it is recorded. */
  readonly prices?: boolean;
  /** Only the top-buys poster reads this. */
  readonly count?: TopBuyCount;
  /** Which poster the caller is drawing — it lands in the audit row. */
  readonly kind?: PosterKind;
}

/**
 * WHO MAY MAKE WHICH POSTER.
 *
 * Three ways in, and only the first is a capability. The other two are
 * RELATIONSHIPS — the first authorization in this codebase that is not "what key
 * do you hold" but "who are you to this row" — and they exist because the whole
 * point of a poster is that the person on it posts it. `viewer` is the empty
 * capability set (`packages/core/src/capabilities.ts`), so a player and a team
 * owner hold nothing at all; gating posters on `registration.review` alone meant
 * the sharing loop only ever worked if the organizer generated every card by
 * hand and sent it on.
 *
 * A relationship grants ONE subject, never a category. A player earns their own
 * card, an owner earns their own squad sheet, and neither earns anybody else's —
 * which is why this is a list of ids rather than a boolean, and why every source
 * function checks membership of that list rather than re-deriving the rule.
 */
interface PosterGrant {
  /** `registration.review` over this season: every player, every team. */
  readonly organizer: boolean;
  /** Registrations this person IS. Their own card, and no other. */
  readonly ownRegistrationIds: readonly string[];
  /** Teams this person owns. Their own squad sheet, and no other. */
  readonly ownTeamIds: readonly string[];
}

interface Gate {
  readonly personId: string;
  readonly competition: { id: string; orgId: string; slug: string; name: string };
  readonly logoKey: string | null;
  /** Published seasons have public pages a poster can point back to. */
  readonly published: boolean;
  readonly showBranding: boolean;
  /** What the season's auction counts in — every price on a poster is in it. */
  readonly unit: MoneyUnit;
  /** Initials or the cricketer for a player with no photo (0107). */
  readonly noPhoto: NoPhotoStyle;
  /** How a team with no logo is drawn (0111): the shield or initials. */
  readonly teamBadge: TeamBadge;
  readonly grant: PosterGrant;
}

/**
 * THE REGISTRATIONS THIS PERSON IS.
 *
 * Read under a tenant context carrying `personId` and NO org, on purpose. The
 * `registrations_tenant` policy admits a row when `org_id` matches the session's
 * org OR `person_id` matches the session's person; with no org set the first
 * disjunct is NULL and the database itself returns nothing but this person's own
 * rows. The `eq(person_id)` predicate below is therefore the second lock on the
 * same door — if it were ever dropped in a refactor, RLS would still refuse.
 */
async function ownRegistrationsIn(personId: string, competitionId: string): Promise<string[]> {
  const rows = await withTenantDb(dbHandle, { personId }, (db) =>
    db
      .select({ id: registrations.id })
      .from(registrations)
      .where(
        and(
          eq(registrations.competitionId, competitionId),
          eq(registrations.personId, personId),
          // A poster asserts a verdict about an accepted player. A withdrawn or
          // rejected registration is not one, and its holder is not owed a card
          // saying otherwise.
          eq(registrations.status, "approved"),
        ),
      ),
  );
  return rows.map((row) => row.id);
}

// Who owns a team moved to ./team-ownership (lineups read it too); re-exported
// so the poster and auction callers keep their import.
export { ownTeamsIn, ownedTeamIdsOn };

/**
 * Session → who you are here → what that earns you.
 *
 * The refusals are deliberately unequal. A MEMBER who holds no key and owns
 * nothing gets 403: they can already see this season exists on every other
 * console surface, so a 404 would be a fiction. Everyone else gets 404 — whether
 * this org runs a season called `mumbai-corporate-2026` is not a fact an
 * outsider gets to confirm by reading a status code.
 */
async function gate(slug: string): Promise<Gate | PosterRefusal> {
  const session = await currentSession();
  if (session === null) {
    return { ok: false, status: 401, message: "Sign in to generate posters." };
  }
  return posterGateFor(session.personId, slug);
}

/**
 * The decision itself, given a person.
 *
 * Split from `gate` so the whole of it can be exercised without a cookie jar:
 * `currentSession` reads `next/headers`, which exists only inside a request, and
 * an authorization rule that can only be tested through an HTTP round trip is an
 * authorization rule that does not get tested. Everything above this line is
 * "who is asking"; everything below is "what may they have".
 */
export async function posterGateFor(personId: string, slug: string): Promise<Gate | PosterRefusal> {
  /*
   * A player need not be a member of the club whose season they played in, and
   * most are not — `resolveCompetition` joins `org_members` and would 404 them
   * out of their own card. So membership is looked up as a FACT here rather
   * than used as the gate, and the slug is resolved without it when it is
   * absent. `competitionForRegistration` is the existing no-membership lookup
   * (it is what the public registration link already uses); nothing personal
   * comes back from it, and what does is what /c/[slug] prints in public.
   */
  const member = await resolveCompetition(systemDb, personId, slug);
  const open = member === null ? await competitionForRegistration(systemDb, slug) : null;
  // Four fields, named one at a time. The two sources have different shapes and
  // a spread-plus-cast would have compiled just as well the day one of them
  // stopped carrying `orgId`.
  const source = member ?? open;
  if (source === null) {
    return { ok: false, status: 404, message: "Not available." };
  }
  const competition = { id: source.id, orgId: source.orgId, slug, name: source.name };

  const organizer =
    member !== null &&
    (await withTenantDb(dbHandle, { personId, orgId: competition.orgId }, (db) =>
      canCompetition(
        db,
        personId,
        { orgId: competition.orgId, competitionId: competition.id },
        "registration.review",
      ),
    ));

  // An organizer's grant already covers every subject, so the two relationship
  // reads are skipped rather than computed and discarded.
  const [ownRegistrationIds, ownTeamIds] = organizer
    ? [[] as string[], [] as string[]]
    : await Promise.all([
        ownRegistrationsIn(personId, competition.id),
        member === null ? Promise.resolve<string[]>([]) : ownTeamsIn(personId, competition),
      ]);

  if (!organizer && ownRegistrationIds.length === 0 && ownTeamIds.length === 0) {
    return member !== null
      ? { ok: false, status: 403, message: "You can't generate posters for this season." }
      : { ok: false, status: 404, message: "Not available." };
  }

  const [row] = await withTenantDb(dbHandle, { personId, orgId: competition.orgId }, (db) =>
    db
      .select({
        tier: competitions.tier,
        logoKey: competitions.logoUrl,
        unit: competitions.auctionUnit,
        visibility: competitions.visibility,
        noPhoto: competitions.noPhotoStyle,
        teamBadge: competitions.teamBadge,
      })
      .from(competitions)
      .where(eq(competitions.id, competition.id))
      .limit(1),
  );
  return {
    personId,
    competition,
    logoKey: row?.logoKey ?? null,
    published: row?.visibility === "public",
    // Unreadable tier falls back to `free`: see posterShowsAddress.
    showBranding: posterShowsAddress(row?.tier),
    unit: row?.unit ?? "inr",
    noPhoto: isNoPhotoStyle(row?.noPhoto) ? row.noPhoto : "initials",
    teamBadge: isTeamBadge(row?.teamBadge) ? row.teamBadge : DEFAULT_TEAM_BADGE,
    grant: { organizer, ownRegistrationIds, ownTeamIds },
  };
}

/**
 * Does this grant cover THIS subject, and under which authority?
 *
 * Returns the provenance the audit row records, or null for a refusal. Written
 * once so the player route and the team route cannot drift into two different
 * answers — the shape of bug where one subject is checked and the other is
 * merely assumed to have been.
 */
function posterVia(
  grant: PosterGrant,
  own: readonly string[],
  subjectId: string,
  mine: "self" | "owner",
): "organizer" | "self" | "owner" | null {
  if (grant.organizer) {
    return "organizer";
  }
  return own.includes(subjectId) ? mine : null;
}

/**
 * Record that a face and a name left the system as a file.
 *
 * Subject is the REGISTRATION, not the competition — and that is the one place
 * this deliberately differs from `recordRegistrationExport`, whose subject is
 * the whole intake because an export is an act on the intake. A poster is an act
 * on one person, so it belongs on that person's timeline, which is precisely
 * where somebody exercising a DPDP access request would go looking for it.
 *
 * `photo` is on the row because it is the fact that matters most later: whether
 * this artefact carried the person's image, or the monogram their withheld
 * consent earned them.
 */
async function recordPosterGenerated(
  db: Db,
  gated: Gate,
  detail: {
    action: "registration.poster_generated" | "team.poster_generated" | "season.poster_generated";
    subject: string;
    kind: PosterKind;
    theme: PosterTheme;
    size: PosterSize;
    photo?: "included" | "withheld";
    squadSize?: number;
    /** Whether the money was on the artefact. */
    prices?: boolean | undefined;
    /** How the actor earned it — see `PosterGrant`. */
    via: "organizer" | "self" | "owner";
  },
): Promise<void> {
  await db.insert(auditLog).values({
    id: newId(),
    actor: gated.personId,
    action: detail.action,
    scopeType: "org",
    scopeId: gated.competition.orgId,
    subject: detail.subject,
    meta: {
      competitionId: gated.competition.id,
      // WHICH poster. One act produced five shapes of artefact once the studio
      // grew; a row that only said "team.poster_generated" could no longer say
      // whether the thing that left the building carried prices or not.
      kind: detail.kind,
      theme: detail.theme,
      size: detail.size,
      ...(detail.prices === undefined ? {} : { prices: detail.prices ? "shown" : "hidden" }),
      // An officer taking a copy of a civilian's face and a civilian taking a
      // copy of their own are the same row shape and NOT the same event. The
      // audit trail says which, because the whole reason this row exists is for
      // somebody reading it back later to be able to tell.
      via: detail.via,
      ...(detail.photo !== undefined ? { photo: detail.photo } : {}),
      ...(detail.squadSize !== undefined ? { squadSize: String(detail.squadSize) } : {}),
    },
  });
}

// --- Player -----------------------------------------------------------------

export async function playerPosterSource(
  slug: string,
  registrationId: string,
  request: PosterRequest,
): Promise<PosterResult<PlayerPosterInput>> {
  const gated = await gate(slug);
  if ("ok" in gated) {
    return gated;
  }
  return playerPosterFrom(gated, registrationId, request);
}

/** The gated half, reachable from a test — see `posterGateFor`. */
export async function playerPosterFor(
  personId: string,
  slug: string,
  registrationId: string,
  request: PosterRequest,
): Promise<PosterResult<PlayerPosterInput>> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : playerPosterFrom(gated, registrationId, request);
}

async function playerPosterFrom(
  gated: Gate,
  registrationId: string,
  request: PosterRequest,
): Promise<PosterResult<PlayerPosterInput>> {
  /*
   * THE SUBJECT, CHECKED AGAINST THE GRANT.
   *
   * The gate proves the caller may make SOME poster here; this proves it is
   * this one. A player who holds a card of their own must not be able to walk
   * the registration ids of everyone else in the season — the id is in their
   * own URL, and the next id is a guess away.
   *
   * 404, not 403: to a player, another player's registration id is a row they
   * have no business knowing exists, and the refusal reads the same as one for
   * an id that never existed.
   */
  const via = posterVia(gated.grant, gated.grant.ownRegistrationIds, registrationId, "self");
  if (via === null) {
    return { ok: false, status: 404, message: "Not available." };
  }

  const read = await withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      const [row] = await db
        .select({
          playerName: shownName,
          photoKey: shownPhotoKey,
          photoConsentAt: shownPhotoConsentAt,
          dateOfBirth: registrations.dateOfBirth,
          adultConfirmedAt: registrations.adultConfirmedAt,
          role: registrations.role,
          number: registrations.registrationNumber,
          jerseyNumber: registrations.jerseyNumber,
          status: registrations.status,
          isIcon: registrations.isIcon,
          isCaptain: registrations.isCaptain,
          isRetained: registrations.isRetained,
          preSignedTeamId: registrations.teamId,
          offlinePrice: registrations.offlinePrice,
        })
        .from(registrations)
        .innerJoin(people, eq(people.id, registrations.personId))
        // The competition predicate is the tenant binding, not a filter: a
        // registration id lifted from another season must not resolve here even
        // for a member of this org.
        .where(
          and(
            eq(registrations.id, registrationId),
            eq(registrations.competitionId, gated.competition.id),
          ),
        )
        .limit(1);
      if (row === undefined || row.status !== "approved") {
        return null;
      }

      const [lot] = await db
        .select({
          status: lots.status,
          soldPrice: lots.soldPrice,
          basePrice: lots.basePrice,
          lotNumber: lots.lotNumber,
          buyerTeamId: paddles.teamId,
        })
        .from(lots)
        .innerJoin(auctions, eq(auctions.id, lots.auctionId))
        .leftJoin(paddles, eq(paddles.id, lots.soldToPaddleId))
        .where(
          and(
            eq(lots.registrationId, registrationId),
            eq(auctions.competitionId, gated.competition.id),
            ne(auctions.status, "abandoned"),
            isRealAuction(),
          ),
        )
        .limit(1);

      // A lot the room SOLD outranks every mark: a captain named after the
      // night was bought, and the poster is about the sale.
      const preSigned = lot?.status !== "sold" && isPreSigned(row);

      // With no lot yet, whether the player is still IN an auction depends on
      // the season's auction: one that has finished without them is not a pool.
      const seasonAuction =
        lot === undefined
          ? ((
              await db
                .select({ status: auctions.status, enteredByHand: auctions.enteredByHand })
                .from(auctions)
                .where(
                  and(
                    eq(auctions.competitionId, gated.competition.id),
                    ne(auctions.status, "abandoned"),
                    isRealAuction(),
                  ),
                )
                .limit(1)
            )[0] ?? null)
          : null;
      // Results entered by hand (0105): placed on a team with no price typed,
      // so no lot — but bought all the same.
      // Before Publish, a season declared as held offline (0110) counts its
      // placed players as bought too — see `handPlacedIn`.
      const handPlaced =
        lot === undefined && (await handPlacedIn(db, gated.competition.id, seasonAuction));
      const placedByHand = !preSigned && handPlaced && row.preSignedTeamId !== null;
      const teamId = preSigned || placedByHand ? row.preSignedTeamId : (lot?.buyerTeamId ?? null);
      const team =
        teamId === null
          ? undefined
          : (
              await db
                .select({
                  name: teams.name,
                  shortName: teams.shortName,
                  logoKey: teams.logoUrl,
                  colour: teams.primaryColor,
                })
                .from(teams)
                .where(and(eq(teams.id, teamId), eq(teams.competitionId, gated.competition.id)))
                .limit(1)
            )[0];

      const outcome = placedByHand
        ? ("sold" as const)
        : outcomeOf(
            preSigned ? preSignedKind(row) : null,
            lot?.status,
            seasonAuction?.status ?? null,
          );
      if (outcome === null || row.playerName === null) {
        return null;
      }

      /*
       * DPDP §5: `photoConsentAt` is what makes `photoUrl` renderable, and a
       * poster is the most durable, most forwarded thing this product makes. A
       * photo without a timestamp beside it never reaches the renderer — the
       * model already draws a monogram for exactly this case, so the withheld
       * answer is a designed one rather than a hole.
       *
       * PRR P0-2 (DPDP §9): and never a minor's face, whatever consent was
       * recorded — a poster is a public surface the moment it is forwarded,
       * so it takes the same age gate as /c and the live rooms
       * (`publicPhotoUrl`). Decided HERE, before `inlineStoredImage` reads a
       * single byte, so a withheld photo is never fetched at all.
       */
      const photoKey =
        row.photoConsentAt === null ||
        !mayPublishPhoto(row.dateOfBirth, new Date(), row.adultConfirmedAt !== null)
          ? null
          : row.photoKey;

      await recordPosterGenerated(db, gated, {
        action: "registration.poster_generated",
        subject: registrationId,
        kind: "player",
        theme: request.theme,
        size: request.size,
        prices: request.prices,
        photo: photoKey === null ? "withheld" : "included",
        via,
      });

      return {
        playerName: row.playerName,
        number: row.number,
        role: row.role ?? "",
        photoKey,
        outcome,
        pricePaise:
          outcome === "sold" ? (lot?.soldPrice ?? (placedByHand ? row.offlinePrice : null)) : null,
        basePricePaise: outcome === "pool" ? (lot?.basePrice ?? null) : null,
        lotNumber: lot?.lotNumber ?? null,
        jerseyNumber: row.jerseyNumber,
        teamName: outcome === "pool" ? null : (team?.name ?? null),
        teamShortName: team?.shortName ?? null,
        teamCrestKey: team?.logoKey ?? null,
        teamColor:
          teamId === null || team === undefined
            ? null
            : ((await teamColoursOf(db, gated.competition.id)).get(teamId) ?? team.colour),
      };
    },
  );

  if (read === null) {
    return {
      ok: false,
      status: 404,
      message: "There is no poster for this player — they are not in this season's auction.",
    };
  }

  // Media resolution is IO against the object store, so it happens after the
  // transaction has committed rather than holding a tenant connection open
  // while a file is read.
  const [photoUrl, teamCrestUrl, competitionLogoUrl] = await Promise.all([
    // The hero photo is drawn up to 728px wide on a story; a crest and a
    // season logo never exceed a couple of hundred.
    inlineStoredImage(read.photoKey, 768),
    inlineStoredImage(read.teamCrestKey, 256),
    inlineStoredImage(gated.logoKey, 256),
  ]);

  return {
    ok: true,
    showBranding: gated.showBranding,
    noPhoto: gated.noPhoto,
    teamBadge: gated.teamBadge,
    filename: posterFilename(gated.competition.slug, read.playerName, request.size),
    shareUrl:
      gated.published && read.number !== ""
        ? `${env.PUBLIC_BASE_URL}/c/${encodeURIComponent(gated.competition.slug)}/p/${encodeURIComponent(read.number)}?ref=qr`
        : null,
    input: {
      playerName: read.playerName,
      number: read.number,
      jerseyNumber: read.jerseyNumber,
      lotNumber: read.lotNumber,
      basePricePaise: read.basePricePaise,
      role: read.role,
      photoUrl,
      outcome: read.outcome,
      pricePaise: read.pricePaise,
      teamName: read.teamName,
      teamShortName: read.teamShortName,
      teamCrestUrl,
      teamColor: read.teamColor,
      competitionName: gated.competition.name,
      competitionLogoUrl,
      unit: gated.unit,
    },
  };
}

/** The season's public page — what a squad or season poster's QR code opens. */
function seasonShareUrl(gated: Gate): string | null {
  return gated.published
    ? `${env.PUBLIC_BASE_URL}/c/${encodeURIComponent(gated.competition.slug)}?ref=qr`
    : null;
}

// --- Team -------------------------------------------------------------------

/**
 * A squad row for a person with no name on file. The player poster refuses that
 * record outright — a poster OF somebody has to be able to say who — but a
 * squad sheet is a list, and quietly dropping a row from a list is how a team
 * poster ends up missing a player nobody notices is missing.
 */
const UNNAMED = "Unnamed player";

export async function teamPosterSource(
  slug: string,
  teamId: string,
  request: PosterRequest,
): Promise<PosterResult<TeamPosterInput>> {
  const gated = await gate(slug);
  if ("ok" in gated) {
    return gated;
  }
  return teamPosterFrom(gated, teamId, request);
}

/** The gated half, reachable from a test — see `posterGateFor`. */
export async function teamPosterFor(
  personId: string,
  slug: string,
  teamId: string,
  request: PosterRequest,
): Promise<PosterResult<TeamPosterInput>> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : teamPosterFrom(gated, teamId, request);
}

async function teamPosterFrom(
  gated: Gate,
  teamId: string,
  request: PosterRequest,
): Promise<PosterResult<TeamPosterInput>> {
  // An owner earns their own squad sheet. A rival's roster and every price in
  // it is exactly what DA-30 withholds from them everywhere else, and a poster
  // route would hand it over rendered.
  const via = posterVia(gated.grant, gated.grant.ownTeamIds, teamId, "owner");
  if (via === null) {
    return { ok: false, status: 404, message: "Not available." };
  }

  const read = await withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      const [team] = await db
        .select({
          name: teams.name,
          shortName: teams.shortName,
          logoKey: teams.logoUrl,
          colour: teams.primaryColor,
          coachName: teams.coachName,
        })
        .from(teams)
        .where(and(eq(teams.id, teamId), eq(teams.competitionId, gated.competition.id)))
        .limit(1);
      if (team === undefined) {
        return null;
      }
      const auction = await liveAuction(db, gated.competition.id);
      const handPlaced = await handPlacedIn(db, gated.competition.id, auction);
      // "Meet the squad" draws no money, so before an auction exists it is the
      // captain and icons the organizer has already named. The squad sheet
      // prints a purse, and an invented one is fiction — it waits, unless the
      // results are being typed in for a season run offline.
      if (auction === null && !handPlaced && request.kind !== "reveal") {
        return null;
      }
      const squad = await squadOf(db, gated.competition.id, auction, teamId, handPlaced);

      await recordPosterGenerated(db, gated, {
        action: "team.poster_generated",
        subject: teamId,
        kind: request.kind === "reveal" ? "reveal" : "team",
        theme: request.theme,
        size: request.size,
        prices: request.prices,
        squadSize: squad.members.length,
        via,
      });

      return {
        teamName: team.name,
        teamShortName: team.shortName,
        teamCrestKey: team.logoKey,
        teamColor: (await teamColoursOf(db, gated.competition.id)).get(teamId) ?? team.colour,
        coachName: team.coachName,
        members: squad.members,
        spentPaise: squad.spentPaise,
        // No purse is known until results are published: "left" is then
        // zero rather than a number nobody set.
        pursePaise: auction === null ? squad.spentPaise : pursePerTeamOf(auction.config),
      };
    },
  );

  if (read === null) {
    return {
      ok: false,
      status: 404,
      message:
        "There is no squad poster for this team yet — a squad and a purse only exist once the season has an auction.",
    };
  }

  const [teamCrestUrl, competitionLogoUrl, members] = await Promise.all([
    inlineStoredImage(read.teamCrestKey, 256),
    inlineStoredImage(gated.logoKey, 256),
    withFaces(read.members, FACE_PX),
  ]);

  return {
    ok: true,
    showBranding: gated.showBranding,
    noPhoto: gated.noPhoto,
    teamBadge: gated.teamBadge,
    // The squad's own page: a QR on a squad sheet should open that squad.
    shareUrl: gated.published
      ? `${env.PUBLIC_BASE_URL}/c/${encodeURIComponent(gated.competition.slug)}/t/${slugifyName(read.teamName)}?ref=qr`
      : null,
    filename: posterFilename(gated.competition.slug, `${read.teamName} squad`, request.size),
    input: {
      teamName: read.teamName,
      teamShortName: read.teamShortName,
      teamCrestUrl,
      teamColor: read.teamColor,
      coachName: read.coachName,
      competitionName: gated.competition.name,
      competitionLogoUrl,
      unit: gated.unit,
      members,
      spentPaise: read.spentPaise,
      pursePaise: read.pursePaise,
    },
  };
}

// --- The squad, read once for every poster that needs one -------------------

/**
 * A squad member as the DATABASE has them: the photo is still a key and a
 * consent timestamp, because whether it may be drawn is decided here and the
 * bytes are fetched afterwards, outside the tenant transaction.
 */
interface SquadRow extends Omit<TeamPosterMember, "photoUrl"> {
  readonly photoKey: string | null;
}

/** The face size a squad tile is drawn at, with room for the story's bigger grid. */
const FACE_PX = 360;
/** A face on the season sheet is a coin; a 128px thumbnail is generous for it. */
const SEASON_FACE_PX = 160;

/** The one non-abandoned auction — migration 0029 permits no more. */
async function liveAuction(
  db: Db,
  competitionId: string,
): Promise<{ id: string; config: unknown; status: string; enteredByHand: boolean } | null> {
  const [auction] = await db
    .select({
      id: auctions.id,
      config: auctions.config,
      status: auctions.status,
      enteredByHand: auctions.enteredByHand,
    })
    .from(auctions)
    .where(
      and(
        eq(auctions.competitionId, competitionId),
        ne(auctions.status, "abandoned"),
        isRealAuction(),
      ),
    )
    .limit(1);
  return auction ?? null;
}

/**
 * EVERY TEAM ITS OWN COLOUR, for the whole season at once (`seasonTeamColours`):
 * the organizer's colour where set, else a palette colour no other team in the
 * season wears. Read per poster so a squad sheet, a player card and the
 * all-squads sheet always agree on a team's colour.
 */
async function teamColoursOf(db: Db, competitionId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: teams.id, color: teams.primaryColor })
    .from(teams)
    .where(eq(teams.competitionId, competitionId));
  return seasonTeamColours(rows);
}

/**
 * ARE THIS SEASON'S RESULTS TYPED IN BY HAND?
 *
 * After "Publish teams" the hand-entered auction says so (`enteredByHand`).
 * Before it, a season declared as held offline (0110) is already typing its
 * results in: every player placed on a team IS bought, with the price typed
 * beside them. The public squad page has read it this way all along
 * (`publicTeam`'s `handPlaced`); the posters waited for Publish, so a BPL-4
 * squad poster showed only its captain and icon and every placed player's
 * card said "In the pool — bid for me" (founder, 2026-10-06).
 */
async function handPlacedIn(
  db: Db,
  competitionId: string,
  auction: { enteredByHand: boolean } | null,
): Promise<boolean> {
  if (auction !== null) {
    return auction.enteredByHand;
  }
  const [row] = await db
    .select({ source: competitions.auctionSource })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  return row?.source === "imported";
}

/**
 * BEFORE OR AFTER THE NIGHT.
 *
 * Before the room opens, a season sheet is the snapshot an organizer posts to
 * build up to auction night — the teams and the captains and icons they
 * already have — and "Season results" over it would be a false headline.
 */
function seasonStageOf(
  auction: { status: string; enteredByHand: boolean } | null,
  handPlaced: boolean,
): SeasonStage {
  // Results typed in after a night held elsewhere (0105, 0110) are "after".
  if (handPlaced) {
    return "after";
  }
  // `scheduled` is an auction created but not opened: no lot has come up yet.
  return auction === null || auction.status === "scheduled" ? "before" : "after";
}

/**
 * ONE SQUAD: the pre-signed players and the ones the room bought.
 *
 * Icons, captains and retained players never went to the block, so they have no
 * lot and no price — and a squad poster that showed only the auctioned players
 * would leave the two best-known names in the franchise off the image the owner
 * posts. Shared by the squad poster, the reveal and the season sheet so the
 * three can never disagree about who is in a team.
 *
 * With no auction yet (`auction` null) there is nothing bought, and the
 * pre-signed players are the whole squad.
 *
 * RESULTS ENTERED BY HAND (0105): a player placed on the team with no price
 * typed has no lot either — so for such an auction every member without a
 * sold lot is read here, pre-signed or not, and shown at no price.
 */
async function squadOf(
  db: Db,
  competitionId: string,
  auction: { id: string; enteredByHand: boolean } | null,
  teamId: string,
  /** Results typed in by hand (`handPlacedIn`): every placed player counts. */
  handPlaced: boolean,
): Promise<{ members: SquadRow[]; spentPaise: number }> {
  const auctionId = auction?.id ?? null;
  const preSigned = await db
    .select({
      registrationId: registrations.id,
      name: shownName,
      role: registrations.role,
      photoKey: shownPhotoKey,
      photoConsentAt: shownPhotoConsentAt,
      dateOfBirth: registrations.dateOfBirth,
      adultConfirmedAt: registrations.adultConfirmedAt,
      isIcon: registrations.isIcon,
      isCaptain: registrations.isCaptain,
      isRetained: registrations.isRetained,
      offlinePrice: registrations.offlinePrice,
      jerseyNumber: registrations.jerseyNumber,
    })
    .from(registrations)
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(
      and(
        eq(registrations.competitionId, competitionId),
        eq(registrations.teamId, teamId),
        eq(registrations.status, "approved"),
        handPlaced ? sql`true` : preSignedSql,
        // A captain named after the night was bought — the `bought` list below
        // carries them with their price.
        auctionId === null
          ? sql`true`
          : sql`not exists (select 1 from ${lots} where ${lots.registrationId} = ${registrations.id} and ${lots.auctionId} = ${auctionId} and ${lots.status} = 'sold')`,
      ),
    )
    .orderBy(asc(shownName));

  if (auctionId === null) {
    // No auction row: the pre-signed players, and — while results are typed
    // in for a season run offline — everyone placed, at the price typed.
    const signed = preSigned.filter((row) => isPreSigned(row));
    const placed = preSigned
      .filter((row) => !isPreSigned(row))
      .sort((a, b) => (b.offlinePrice ?? -1) - (a.offlinePrice ?? -1));
    return {
      members: [
        ...signed.map((row): SquadRow => ({
          name: row.name ?? UNNAMED,
          role: row.role ?? "",
          pricePaise: null,
          marks: marksOf(row),
          photoKey: posterPhotoKey(row),
          jerseyNumber: row.jerseyNumber,
        })),
        ...placed.map((row): SquadRow => ({
          name: row.name ?? UNNAMED,
          role: row.role ?? "",
          pricePaise: row.offlinePrice,
          marks: [],
          photoKey: posterPhotoKey(row),
          jerseyNumber: row.jerseyNumber,
        })),
      ],
      spentPaise: placed.reduce((total, row) => total + (row.offlinePrice ?? 0), 0),
    };
  }

  const bought = await db
    .select({
      registrationId: registrations.id,
      name: shownName,
      role: registrations.role,
      photoKey: shownPhotoKey,
      photoConsentAt: shownPhotoConsentAt,
      dateOfBirth: registrations.dateOfBirth,
      adultConfirmedAt: registrations.adultConfirmedAt,
      price: lots.soldPrice,
      isIcon: registrations.isIcon,
      isCaptain: registrations.isCaptain,
      isRetained: registrations.isRetained,
      jerseyNumber: registrations.jerseyNumber,
    })
    .from(lots)
    .innerJoin(paddles, eq(paddles.id, lots.soldToPaddleId))
    .innerJoin(registrations, eq(registrations.id, lots.registrationId))
    .innerJoin(people, eq(people.id, registrations.personId))
    .where(and(eq(lots.auctionId, auctionId), eq(lots.status, "sold"), eq(paddles.teamId, teamId)))
    .orderBy(desc(lots.soldPrice));

  const asSigned = (row: (typeof preSigned)[number]): SquadRow => ({
    name: row.name ?? UNNAMED,
    role: row.role ?? "",
    pricePaise: null,
    // Only a hand-entered auction reads an unmarked player here.
    marks: isPreSigned(row) ? marksOf(row) : [],
    photoKey: posterPhotoKey(row),
    jerseyNumber: row.jerseyNumber,
  });
  const members: SquadRow[] = [
    ...preSigned.filter((row) => isPreSigned(row)).map(asSigned),
    ...bought
      // A pre-signed player is excluded from the pool, so this should never
      // fire — but a duplicate would put somebody on their own squad sheet
      // twice, and dropping it costs one Set.
      .filter((row) => !preSigned.some((pre) => pre.registrationId === row.registrationId))
      .map((row): SquadRow => ({
        name: row.name ?? UNNAMED,
        role: row.role ?? "",
        pricePaise: row.price,
        // A player the room bought can still wear the armband the organizer
        // gave them afterwards; what they may NOT wear is "retained", which
        // is a claim about a night that did not happen this way.
        marks: row.isCaptain ? ["captain"] : [],
        photoKey: posterPhotoKey(row),
        jerseyNumber: row.jerseyNumber,
      })),
    // Placed by hand at no price: after everyone with one, as the cheapest.
    ...preSigned.filter((row) => !isPreSigned(row)).map(asSigned),
  ];
  return {
    members,
    spentPaise: bought.reduce((total, row) => total + (row.price ?? 0), 0),
  };
}

/**
 * DPDP §5 AND §9, decided before a byte is read.
 *
 * `photoConsentAt` is what makes a photo renderable, and a poster is the most
 * durable, most forwarded thing this product makes. And never a MINOR's face,
 * whatever consent was recorded (PRR P0-2) — a poster is a public surface the
 * moment it is forwarded, so it takes the same age gate as /c and the live
 * rooms. The model already draws initials for exactly this case.
 */
function posterPhotoKey(row: {
  photoKey: string | null;
  photoConsentAt: Date | null;
  dateOfBirth: string | null;
  adultConfirmedAt: Date | null;
}): string | null {
  return row.photoConsentAt === null ||
    !mayPublishPhoto(row.dateOfBirth, new Date(), row.adultConfirmedAt !== null)
    ? null
    : row.photoKey;
}

/**
 * The faces, fetched after the transaction has committed rather than holding a
 * tenant connection open while twenty files are read.
 */
async function withFaces(rows: readonly SquadRow[], px: number): Promise<TeamPosterMember[]> {
  const photos = await Promise.all(rows.map((row) => inlineStoredImage(row.photoKey, px)));
  return rows.map((row, index) => ({
    name: row.name,
    role: row.role,
    pricePaise: row.pricePaise,
    marks: row.marks,
    photoUrl: photos[index] ?? null,
    jerseyNumber: row.jerseyNumber ?? null,
  }));
}

// --- The season: top buys, and every squad ----------------------------------

/**
 * WHY THESE TWO ARE ORGANIZER-ONLY.
 *
 * A player earns their own card and an owner earns their own squad; neither
 * earns a poster of the whole auction. "Top 5 buys" and "All squads" name every
 * franchise's business and every price in it — precisely what DA-30 withholds
 * from a rival owner everywhere else in the product — so the relationship
 * grants do not reach them. `registration.review` does.
 */
function seasonVia(gated: Gate): "organizer" | null {
  return gated.grant.organizer ? "organizer" : null;
}

export async function topBuysPosterSource(
  slug: string,
  request: PosterRequest,
): Promise<PosterResult<TopBuysPosterInput>> {
  const gated = await gate(slug);
  return "ok" in gated ? gated : topBuysPosterFrom(gated, request);
}

/** The gated half, reachable from a test — see `posterGateFor`. */
export async function topBuysPosterFor(
  personId: string,
  slug: string,
  request: PosterRequest,
): Promise<PosterResult<TopBuysPosterInput>> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : topBuysPosterFrom(gated, request);
}

async function topBuysPosterFrom(
  gated: Gate,
  request: PosterRequest,
): Promise<PosterResult<TopBuysPosterInput>> {
  if (seasonVia(gated) === null) {
    return { ok: false, status: 404, message: "Not available." };
  }
  const count = request.count ?? 5;
  const read = await withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      const auction = await liveAuction(db, gated.competition.id);
      const handPlaced = await handPlacedIn(db, gated.competition.id, auction);
      if (auction === null && !handPlaced) {
        return null;
      }
      const rows =
        auction === null
          ? // Typed in for a season run offline, not yet published: the
            // prices sit on the registrations (`offline_price`).
            await db
              .select({
                name: shownName,
                role: registrations.role,
                photoKey: shownPhotoKey,
                photoConsentAt: shownPhotoConsentAt,
                dateOfBirth: registrations.dateOfBirth,
                adultConfirmedAt: registrations.adultConfirmedAt,
                price: registrations.offlinePrice,
                teamId: teams.id,
                teamName: teams.name,
                teamShortName: teams.shortName,
                teamColor: teams.primaryColor,
                teamCrestKey: teams.logoUrl,
              })
              .from(registrations)
              .innerJoin(teams, eq(teams.id, registrations.teamId))
              .innerJoin(people, eq(people.id, registrations.personId))
              .where(
                and(
                  eq(registrations.competitionId, gated.competition.id),
                  eq(registrations.status, "approved"),
                  sql`${registrations.offlinePrice} is not null`,
                  sql`not ${preSignedSql}`,
                ),
              )
              .orderBy(desc(registrations.offlinePrice), asc(registrations.registrationNumber))
              .limit(Math.max(...TOP_BUY_COUNTS))
          : await db
              .select({
                name: shownName,
                role: registrations.role,
                photoKey: shownPhotoKey,
                photoConsentAt: shownPhotoConsentAt,
                dateOfBirth: registrations.dateOfBirth,
                adultConfirmedAt: registrations.adultConfirmedAt,
                price: lots.soldPrice,
                teamId: teams.id,
                teamName: teams.name,
                teamShortName: teams.shortName,
                teamColor: teams.primaryColor,
                teamCrestKey: teams.logoUrl,
              })
              .from(lots)
              .innerJoin(paddles, eq(paddles.id, lots.soldToPaddleId))
              .innerJoin(teams, eq(teams.id, paddles.teamId))
              .innerJoin(registrations, eq(registrations.id, lots.registrationId))
              .innerJoin(people, eq(people.id, registrations.personId))
              .where(and(eq(lots.auctionId, auction.id), eq(lots.status, "sold")))
              .orderBy(desc(lots.soldPrice), asc(registrations.registrationNumber))
              // The biggest list the studio offers, so the query never reads a
              // season's whole sale sheet to print three rows of it.
              .limit(Math.max(...TOP_BUY_COUNTS));
      if (rows.length === 0) {
        return null;
      }

      await recordPosterGenerated(db, gated, {
        action: "season.poster_generated",
        subject: gated.competition.id,
        kind: "top",
        theme: request.theme,
        size: request.size,
        prices: request.prices,
        squadSize: Math.min(rows.length, count),
        via: "organizer",
      });
      const colours = await teamColoursOf(db, gated.competition.id);
      return rows.map((row) => ({ ...row, teamColor: colours.get(row.teamId) ?? row.teamColor }));
    },
  );

  if (read === null) {
    return {
      ok: false,
      status: 404,
      message: "There are no buys to rank yet — this poster needs at least one sold lot.",
    };
  }

  const [competitionLogoUrl, photos, crests] = await Promise.all([
    inlineStoredImage(gated.logoKey, 256),
    Promise.all(read.map((row) => inlineStoredImage(posterPhotoKey(row), FACE_PX))),
    Promise.all(read.map((row) => inlineStoredImage(row.teamCrestKey, 128))),
  ]);

  return {
    ok: true,
    showBranding: gated.showBranding,
    noPhoto: gated.noPhoto,
    teamBadge: gated.teamBadge,
    shareUrl: seasonShareUrl(gated),
    filename: posterFilename(gated.competition.slug, `top ${String(count)}`, request.size),
    input: {
      competitionName: gated.competition.name,
      competitionLogoUrl,
      unit: gated.unit,
      count,
      buys: read.map((row, index) => ({
        playerName: row.name ?? UNNAMED,
        role: row.role ?? "",
        photoUrl: photos[index] ?? null,
        pricePaise: row.price ?? 0,
        teamName: row.teamName,
        teamShortName: row.teamShortName,
        teamColor: row.teamColor,
        teamCrestUrl: crests[index] ?? null,
      })),
    },
  };
}

export async function seasonPosterSource(
  slug: string,
  request: PosterRequest,
): Promise<PosterResult<SeasonPosterInput>> {
  const gated = await gate(slug);
  return "ok" in gated ? gated : seasonPosterFrom(gated, request);
}

/** The gated half, reachable from a test — see `posterGateFor`. */
export async function seasonPosterFor(
  personId: string,
  slug: string,
  request: PosterRequest,
): Promise<PosterResult<SeasonPosterInput>> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : seasonPosterFrom(gated, request);
}

async function seasonPosterFrom(
  gated: Gate,
  request: PosterRequest,
): Promise<PosterResult<SeasonPosterInput>> {
  if (seasonVia(gated) === null) {
    return { ok: false, status: 404, message: "Not available." };
  }
  const read = await withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      // No auction yet is not a refusal: the pre-auction snapshot is exactly
      // the teams with the captains and icons already named.
      const auction = await liveAuction(db, gated.competition.id);
      const handPlaced = await handPlacedIn(db, gated.competition.id, auction);
      const stage = seasonStageOf(auction, handPlaced);
      const franchises = await db
        .select({
          id: teams.id,
          name: teams.name,
          shortName: teams.shortName,
          colour: teams.primaryColor,
          logoKey: teams.logoUrl,
        })
        .from(teams)
        .where(eq(teams.competitionId, gated.competition.id))
        .orderBy(asc(teams.name));
      if (franchises.length === 0) {
        return null;
      }
      const squads = await Promise.all(
        franchises.map((team) => squadOf(db, gated.competition.id, auction, team.id, handPlaced)),
      );

      await recordPosterGenerated(db, gated, {
        action: "season.poster_generated",
        subject: gated.competition.id,
        kind: "season",
        theme: request.theme,
        size: request.size,
        // Before the night there is no price to draw, whatever was asked.
        prices: stage === "before" ? false : request.prices,
        squadSize: squads.reduce((total, squad) => total + squad.members.length, 0),
        via: "organizer",
      });
      const colours = await teamColoursOf(db, gated.competition.id);
      return {
        franchises: franchises.map((team) => ({
          ...team,
          colour: colours.get(team.id) ?? team.colour,
        })),
        squads,
        stage,
      };
    },
  );

  if (read === null) {
    return {
      ok: false,
      status: 404,
      message: "There is no season sheet yet — it needs at least one franchise in the season.",
    };
  }

  const [competitionLogoUrl, crests, rosters] = await Promise.all([
    inlineStoredImage(gated.logoKey, 256),
    Promise.all(read.franchises.map((team) => inlineStoredImage(team.logoKey, 128))),
    Promise.all(read.squads.map((squad) => withFaces(squad.members, SEASON_FACE_PX))),
  ]);

  return {
    ok: true,
    showBranding: gated.showBranding,
    noPhoto: gated.noPhoto,
    teamBadge: gated.teamBadge,
    shareUrl: seasonShareUrl(gated),
    filename: posterFilename(gated.competition.slug, "all squads", request.size),
    input: {
      competitionName: gated.competition.name,
      competitionLogoUrl,
      unit: gated.unit,
      stage: read.stage,
      squads: read.franchises.map((team, index): SeasonSquadInput => ({
        teamName: team.name,
        teamShortName: team.shortName,
        teamColor: team.colour,
        teamCrestUrl: crests[index] ?? null,
        members: rosters[index] ?? [],
        spentPaise: read.squads[index]?.spentPaise ?? 0,
      })),
    },
  };
}

/**
 * The purse the franchise started with, from the config locked at auction
 * creation. The default is a guard against a partial row, not a stand-in for a
 * missing auction — a team with no auction gets no poster at all, because
 * "spent" and "remaining" against an invented purse are two numbers the
 * organizer would have no way to know were fiction.
 */
function pursePerTeamOf(config: unknown): number {
  const parsed = (config ?? {}) as Partial<AuctionConfig>;
  return Number(parsed.pursePerTeam ?? DEFAULT_AUCTION_CONFIG.pursePerTeam);
}

// --- Media ------------------------------------------------------------------

/**
 * Satori cannot use `next/image`, cannot resolve a relative public path, and has
 * no notion of this app's storage port — so every picture on a poster arrives as
 * bytes, inlined here.
 *
 * WebP is deliberately dropped. It is an allowed upload type, but the rasterizer
 * behind `ImageResponse` decodes PNG and JPEG only; handing it a WebP produces a
 * failed render rather than a missing photo. Returning null instead routes the
 * poster through the monogram the model already designs for, which is a poster
 * that looks intentional rather than a 500.
 */
export async function inlineStoredImage(key: string | null, maxPx = 768): Promise<string | null> {
  if (key === null || !isValidMediaKey(key)) {
    return null;
  }
  let bytes: Buffer;
  try {
    // Through the port, capped (P0-6 d): this used to buffer the WHOLE object
    // from the public URL and hand it to the decoder, so one oversized object
    // — the bucket only ever held what the client chose to PUT — cost the
    // public share card its memory. The port stops reading at the upload cap.
    const read = await storage.readObject(key, MAX_IMAGE_BYTES);
    if (read.status !== "ok") {
      return null;
    }
    bytes = read.bytes;
  } catch {
    // A missing object is a monogram, never a failed poster.
    return null;
  }
  const thumb = await thumbnail(bytes, maxPx);
  if (thumb !== null) {
    return dataUri("image/jpeg", thumb);
  }
  // Without the resizer, only what the rasterizer can decode, and only at a
  // size that will not blow a squad poster's memory up twenty-five times over.
  const contentType = imageTypeOf(key);
  return contentType === null || bytes.byteLength > 1_500_000 ? null : dataUri(contentType, bytes);
}

/**
 * WHY THE PHOTOS ARE RESIZED BEFORE THEY REACH THE RASTERIZER.
 *
 * A squad poster inlines twenty-five photos and a season sheet can inline a
 * hundred and fifty. Uploads are allowed up to 5MB each, so the un-resized
 * version of this feature is a route that base64s a third of a gigabyte into a
 * Satori tree — and WebP, an allowed upload type, is not decodable by the
 * rasterizer at all, so those players silently lost their faces to initials.
 *
 * `sharp` is not a new dependency in spirit: Next already ships it for image
 * optimization, and it is now declared directly because this module imports it.
 * It is loaded dynamically and every failure falls back to the raw bytes, so a
 * platform without the native binary draws posters exactly as it did before.
 */
async function thumbnail(bytes: Buffer, maxPx: number): Promise<Buffer | null> {
  try {
    const { default: sharp } = await import("sharp");
    return await sharp(bytes, {
      // A small file may still CLAIM a gigapixel canvas; refuse the decode
      // rather than allocate it (same ceiling as the upload sanitizer).
      limitInputPixels: 40_000_000,
      failOn: "error",
    })
      .rotate()
      .resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
  } catch {
    return null;
  }
}

function imageTypeOf(key: string): string | null {
  if (key.endsWith(".png")) {
    return "image/png";
  }
  return key.endsWith(".jpg") || key.endsWith(".jpeg") ? "image/jpeg" : null;
}

function dataUri(contentType: string, bytes: Buffer): string {
  return `data:${contentType};base64,${bytes.toString("base64")}`;
}

/**
 * The brand mark, read once per process. It is on every free-tier poster, so
 * re-reading and re-encoding 190KB on each request would be the most repeated
 * pointless work in the product.
 */
let brandMark: Promise<string | null> | null = null;

export function posterBrandMark(): Promise<string | null> {
  brandMark ??= readFile(join(process.cwd(), "public", "brand", "mark.png"))
    .then((bytes) => dataUri("image/png", bytes))
    // The wordmark alone still says DesiAuction; a footer with a hole in it does
    // not, and neither does a poster that failed to render over a logo.
    .catch(() => null);
  return brandMark;
}

// --- Filenames --------------------------------------------------------------

function posterFilename(slug: string, subject: string, size: PosterSize): string {
  return `${slug}-${slugifyName(subject)}-${size}.png`;
}

export interface PosterSubject {
  readonly id: string;
  readonly label: string;
  readonly sublabel: string;
}

export interface PosterPicker {
  readonly competitionName: string;
  readonly showBranding: boolean;
  readonly players: readonly PosterSubject[];
  readonly teams: readonly PosterSubject[];
  readonly results?: readonly PosterSubject[];
  /**
   * WHICH POSTERS THIS PERSON MAY MAKE, in the order the studio offers them.
   *
   * Derived from the same grant the image routes enforce, so the studio is
   * never a menu of 404s: the season-wide sheets appear for an organizer and
   * for nobody else, and a kind whose subjects do not exist yet is left out
   * rather than offered and then refused.
   */
  readonly kinds: readonly PosterKind[];
  /**
   * WHY a list is empty, which is not a detail the screen can infer.
   *
   * `season` — these are all of them, and an empty side means the season has
   * none yet ("add a franchise and its squad card appears here").
   * `mine` — these are the subjects THIS person may make, and an empty side
   * means it is not theirs to make. Telling a player to go add a franchise
   * would be wrong about the season and impossible advice besides.
   */
  readonly scope: "season" | "mine";
}

/**
 * WHAT THERE IS TO MAKE A POSTER OF.
 *
 * The picker screen's only read. It reuses the SAME gate as the image routes,
 * and — since a relationship grants one subject rather than a category — the
 * SAME grant narrows the lists. A screen that offered a player the whole season
 * would be a menu of 404s, and one that offered an owner the rival squads would
 * be a menu of 404s that also named every rival's roster in its sublabels.
 *
 * Sold players lead, because the hour after the gavel is when anyone opens this
 * screen and the sale is the thing they came to post. Everyone approved is
 * still offered: a squad list is not only its purchases, and an organizer
 * announcing a pool before auction night has the same reason to want a card.
 */
export async function posterPicker(slug: string): Promise<PosterPicker | PosterRefusal> {
  const gated = await gate(slug);
  return "ok" in gated ? gated : pickerFrom(gated);
}

/** The gated half, reachable from a test — see `posterGateFor`. */
export async function posterPickerFor(
  personId: string,
  slug: string,
): Promise<PosterPicker | PosterRefusal> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : pickerFrom(gated);
}

/** `teams` again, joined through `registrations.team_id` rather than the buyer's paddle. */
const rosterTeam = alias(teams, "roster_team");

async function pickerFrom(gated: Gate): Promise<PosterPicker> {
  return withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      /*
       * SCOPE THE LOTS TO THE AUCTION THAT COUNTS.
       *
       * Migration 0029 permits at most one NON-abandoned auction per
       * competition, but abandoned ones accumulate without limit — and each
       * carries a lot per registration. An unscoped join on
       * `lots.registrationId` therefore returns one row per auction the player
       * was ever listed in, so a season that aborted a night and started again
       * would list every player twice, the second time at a price from an
       * auction nobody ran to the end.
       */
      const [live] = await db
        .select({ id: auctions.id, enteredByHand: auctions.enteredByHand })
        .from(auctions)
        .where(
          and(
            eq(auctions.competitionId, gated.competition.id),
            ne(auctions.status, "abandoned"),
            isRealAuction(),
          ),
        )
        .limit(1);
      const liveAuctionId = live?.id ?? null;
      const handPlaced = await handPlacedIn(db, gated.competition.id, live ?? null);
      /*
       * The narrowing is a PREDICATE, not a filter applied to the results.
       * Reading every registration in the season and then dropping the ones
       * that are not yours still reads them — into a query plan, a log, and the
       * memory of a process serving somebody who may see exactly one row.
       */
      const mine = gated.grant.organizer
        ? undefined
        : {
            players: gated.grant.ownRegistrationIds,
            teams: gated.grant.ownTeamIds,
          };
      const [playerRows, teamRows] = await Promise.all([
        mine !== undefined && mine.players.length === 0
          ? []
          : db
              .select({
                registrationId: registrations.id,
                name: shownName,
                number: registrations.registrationNumber,
                soldPrice: lots.soldPrice,
                offlinePrice: registrations.offlinePrice,
                teamName: teams.name,
                rosterTeamName: rosterTeam.name,
              })
              .from(registrations)
              .innerJoin(people, eq(people.id, registrations.personId))
              // The squad they are on without a sale — pre-signed, or placed by
              // hand at no price (0105).
              .leftJoin(rosterTeam, eq(rosterTeam.id, registrations.teamId))
              .leftJoin(
                lots,
                liveAuctionId === null
                  ? // No auction has been created yet: every player is simply
                    // unsold, and a join that could match nothing says so.
                    sql`false`
                  : and(
                      eq(lots.registrationId, registrations.id),
                      eq(lots.auctionId, liveAuctionId),
                    ),
              )
              .leftJoin(paddles, eq(paddles.id, lots.soldToPaddleId))
              .leftJoin(teams, eq(teams.id, paddles.teamId))
              .where(
                and(
                  eq(registrations.competitionId, gated.competition.id),
                  eq(registrations.status, "approved"),
                  ...(mine === undefined ? [] : [inArray(registrations.id, mine.players)]),
                ),
              )
              /*
               * Sold first, then by the number the player already knows
               * themselves by. NULLS LAST is the load-bearing half: Postgres
               * sorts nulls FIRST on a descending order, so the studio opened
               * on an unsold player in a settled season — the picker's comment
               * has said "sold players lead" since the day it was written, and
               * the query had been doing the opposite.
               */
              .orderBy(
                sql`coalesce(${lots.soldPrice}, ${registrations.offlinePrice}) desc nulls last`,
                asc(registrations.registrationNumber),
              ),
        mine !== undefined && mine.teams.length === 0
          ? []
          : db
              .select({ id: teams.id, name: teams.name, shortName: teams.shortName })
              .from(teams)
              .where(
                and(
                  eq(teams.competitionId, gated.competition.id),
                  ...(mine === undefined ? [] : [inArray(teams.id, mine.teams)]),
                ),
              )
              .orderBy(asc(teams.name)),
      ]);
      // A price typed for a season run offline is a sale too (`handPlacedIn`).
      const sold = playerRows.some(
        (row) =>
          row.soldPrice !== null ||
          (handPlaced && row.offlinePrice !== null && row.rosterTeamName !== null),
      );
      const kinds: PosterKind[] = [];
      const resultRows = gated.grant.organizer
        ? await db
            .select({ id: fixtures.id, number: fixtures.fixtureNumber, note: fixtureResults.note })
            .from(fixtures)
            .innerJoin(
              matches,
              and(
                eq(matches.fixtureId, fixtures.id),
                eq(matches.orgId, fixtures.orgId),
                eq(matches.competitionId, fixtures.competitionId),
              ),
            )
            .innerJoin(
              fixtureResults,
              and(
                eq(fixtureResults.fixtureId, fixtures.id),
                eq(fixtureResults.orgId, fixtures.orgId),
                eq(fixtureResults.competitionId, fixtures.competitionId),
              ),
            )
            .where(
              and(
                eq(fixtures.competitionId, gated.competition.id),
                eq(fixtures.status, "completed"),
                ne(matches.phase, "void"),
                sql`${matches.finishedAt} is not null`,
                eq(fixtureResults.source, "scored"),
              ),
            )
            .orderBy(fixtures.seq)
        : [];
      if (playerRows.length > 0) {
        kinds.push("player");
      }
      if (teamRows.length > 0) {
        // The squad sheet prints a purse, so it waits for the season's auction
        // (in the app, or results entered by hand) — `teamPosterSource` refuses
        // it until then. Offering it anyway was a preview that never loaded.
        // "Meet the squad" draws no money and is there from the first team.
        if (liveAuctionId !== null || handPlaced) {
          kinds.push("team");
        }
        kinds.push("reveal");
      }
      if (gated.grant.organizer && sold) {
        kinds.push("top");
      }
      if (gated.grant.organizer && teamRows.length > 0) {
        kinds.push("season");
      }
      if (resultRows.length > 0) kinds.push("result");
      const namesSeen = new Map<string, number>();
      for (const row of playerRows) {
        const label = row.name ?? "Unnamed";
        namesSeen.set(label, (namesSeen.get(label) ?? 0) + 1);
      }
      return {
        competitionName: gated.competition.name,
        showBranding: gated.showBranding,
        kinds,
        results: resultRows.map((row) => ({
          id: row.id,
          label: `Match ${row.number}`,
          sublabel: row.note ?? "Result",
        })),
        scope: gated.grant.organizer ? ("season" as const) : ("mine" as const),
        players: playerRows.map((row) => {
          const label = row.name ?? "Unnamed";
          const verdict =
            row.teamName !== null && row.soldPrice !== null
              ? row.teamName
              : (row.rosterTeamName ?? "not sold");
          // The registration code means nothing in a picker — it only tells
          // two players of the same name apart, so only they carry it.
          return {
            id: row.registrationId,
            label,
            sublabel: (namesSeen.get(label) ?? 0) > 1 ? `#${row.number} · ${verdict}` : verdict,
          };
        }),
        teams: teamRows.map((row) => ({
          id: row.id,
          label: row.name,
          sublabel: row.shortName ?? "",
        })),
      };
    },
  );
}

export async function resultPosterSource(
  slug: string,
  fixtureId: string,
  request: PosterRequest,
): Promise<PosterResult<ResultPosterInput>> {
  const gated = await gate(slug);
  return "ok" in gated ? gated : resultPosterFrom(gated, fixtureId, request);
}
export async function resultPosterFor(
  personId: string,
  slug: string,
  fixtureId: string,
  request: PosterRequest,
): Promise<PosterResult<ResultPosterInput>> {
  const gated = await posterGateFor(personId, slug);
  return "ok" in gated ? gated : resultPosterFrom(gated, fixtureId, request);
}
async function resultPosterFrom(
  gated: Gate,
  fixtureId: string,
  request: PosterRequest,
): Promise<PosterResult<ResultPosterInput>> {
  if (!gated.grant.organizer) return { ok: false, status: 404, message: "Not available." };
  const read = await withTenantDb(
    dbHandle,
    { personId: gated.personId, orgId: gated.competition.orgId },
    async (db) => {
      if (
        !(await canCompetition(
          db,
          gated.personId,
          { orgId: gated.competition.orgId, competitionId: gated.competition.id },
          "registration.review",
        ))
      )
        return null;
      const [match] = await db
        .select()
        .from(matches)
        .where(
          and(
            eq(matches.fixtureId, fixtureId),
            eq(matches.competitionId, gated.competition.id),
            eq(matches.orgId, gated.competition.orgId),
          ),
        )
        .for("share");
      if (!match || !match.finishedAt || match.phase === "void") return null;
      const [fixture] = await db
        .select()
        .from(fixtures)
        .where(
          and(
            eq(fixtures.id, fixtureId),
            eq(fixtures.competitionId, gated.competition.id),
            eq(fixtures.orgId, gated.competition.orgId),
            eq(fixtures.status, "completed"),
          ),
        );
      const [result] = await db
        .select()
        .from(fixtureResults)
        .where(
          and(
            eq(fixtureResults.fixtureId, fixtureId),
            eq(fixtureResults.competitionId, gated.competition.id),
            eq(fixtureResults.orgId, gated.competition.orgId),
            eq(fixtureResults.source, "scored"),
          ),
        );
      if (!fixture || !result) return null;
      const events = await db
        .select()
        .from(matchEvents)
        .where(eq(matchEvents.fixtureId, fixtureId))
        .orderBy(matchEvents.seq);
      const state = replayMatch(events.map(persistedMatchEvent));
      const derived = deriveResult(state);
      if (
        !state.finished ||
        state.phase === "void" ||
        state.lastSeq !== match.lastSeq ||
        state.attempt !== match.attempt ||
        !derived
      )
        return null;
      const names = await scoringNames(
        db,
        gated.competition.id,
        matchAgeDate(fixture.kickoffAt, match.startedAt),
      );
      const live = publicLiveState(state, names);
      const details = await resultDetailsFor(db, fixtureId, state, names);
      const pom = details?.awards.find((award) => award.kind === "player_of_match");
      let photoKey: string | null = null;
      if (pom?.photoUrl) {
        const [award] = await db
          .select({ winner: matchAwards.winnerRegistrationId })
          .from(matchAwards)
          .where(
            and(
              eq(matchAwards.fixtureId, fixtureId),
              eq(matchAwards.kind, "player_of_match"),
              eq(matchAwards.scope, "match"),
            ),
          )
          .orderBy(desc(matchAwards.createdAt), desc(matchAwards.id))
          .limit(1);
        const [registration] = await db
          .select({ photoKey: shownPhotoKey })
          .from(registrations)
          .innerJoin(people, eq(people.id, registrations.personId))
          .where(
            and(
              eq(registrations.id, award?.winner ?? ""),
              eq(registrations.competitionId, gated.competition.id),
            ),
          );
        photoKey = registration?.photoKey ?? null;
      }
      const teamRows = await db
        .select({ id: teams.id, color: teams.primaryColor })
        .from(teams)
        .where(eq(teams.competitionId, gated.competition.id));
      await recordPosterGenerated(db, gated, {
        action: "season.poster_generated",
        subject: fixtureId,
        kind: "result",
        theme: request.theme,
        size: request.size,
        photo: photoKey ? "included" : "withheld",
        via: "organizer",
      });
      const winner = derived.winnerTeamId ? names.teams[derived.winnerTeamId]?.name : null;
      return { fixture, live, derived, pom, photoKey, teamRows, winner };
    },
  );
  if (!read) return { ok: false, status: 404, message: "Not available." };
  const [logo, photo] = await Promise.all([
    inlineStoredImage(gated.logoKey, 256),
    inlineStoredImage(read.photoKey, 256),
  ]);
  return {
    ok: true,
    showBranding: gated.showBranding,
    noPhoto: gated.noPhoto,
    teamBadge: gated.teamBadge,
    filename: posterFilename(
      gated.competition.slug,
      `match ${read.fixture.fixtureNumber} result`,
      request.size,
    ),
    shareUrl: gated.published
      ? `${env.PUBLIC_BASE_URL}/c/${encodeURIComponent(gated.competition.slug)}/m/${encodeURIComponent(read.fixture.fixtureNumber)}`
      : null,
    input: {
      competitionName: gated.competition.name,
      competitionLogoUrl: logo,
      fixtureNumber: read.fixture.fixtureNumber,
      headline: read.winner
        ? `${read.winner} win`
        : read.derived.outcome === "tie"
          ? "Match tied"
          : read.derived.outcome === "abandoned"
            ? "Match abandoned"
            : "No result",
      margin: read.derived.marginText,
      trustLabel: read.live.trust.replaceAll("_", " "),
      teams: [read.live.teams.home, read.live.teams.away].map((team) => {
        const innings = read.live.innings.find(
          (innings) => innings.battingTeamId === team.id && !innings.superOver,
        );
        return {
          name: team.name,
          color: read.teamRows.find((row) => row.id === team.id)?.color ?? null,
          score: innings
            ? `${String(innings.runs)}/${String(innings.wickets)} (${innings.overs})`
            : "Did not bat",
        };
      }),
      playerOfMatch: read.pom
        ? { name: read.pom.name, photoUrl: photo, figures: read.pom.figures, shots: read.pom.shots }
        : null,
    },
  };
}
