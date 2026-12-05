import { isRealAuction } from "@desiauction/auction";
import { sportPackFor } from "@desiauction/core";
import {
  auctionOwnerInvites,
  auctions,
  paddles,
  people,
  registrations,
  type Db,
} from "@desiauction/db";
import { and, asc, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";

import { personLabel } from "../../lib/person-label";
import { resolvedLots, rulesOf } from "../auction/live-summary";
import { storage } from "../media";
import { registrationStats } from "./registrations";
import { teamsOf, type CompetitionSummary } from "./competitions";
import { consentedPhotoUrl, shownName, shownPhotoConsentAt, shownPhotoKey } from "./shown-name";

/**
 * The Team Workspace (PX "Season Workspace" → Teams): the rich grid of franchise
 * cards and, for one team, the roster detail — squad, purse burndown and every
 * buy price. Derived entirely from read models that already exist: the team
 * list, the resolved auction lots (the source of truth for a buy price), the
 * approved-registration roster, and the paddle actually held for each team.
 *
 * A season with no auction yet is normal: buy prices come back null, purse spent
 * is zero, and the cards read as "nothing bought yet" rather than erroring.
 *
 * DA-30 — WHAT THIS READ MODEL WILL AND WILL NOT SAY:
 *
 * `acceptOwnerJoin` makes every accepted team owner a viewer-level org member,
 * so "a member of this org" includes the rival bidders. Membership therefore
 * buys identity and counts and nothing else:
 *
 *   always      team id, name, short name, colour, crest, owner name,
 *               squad size, approved-player count
 *   `money`     purse total, spend, remaining, purse %, every hammer price,
 *               the squad cap and the top buy
 *   `roster`    the squad itself — player names, phone numbers, roles, marks
 *
 * Gated keys are OMITTED, not nulled: an absent key cannot be read out of the
 * RSC payload, and CSS cannot un-hide what was never serialized.
 */

/**
 * WHO MAY SEE WHAT, IN ONE PLACE (RN-1 §7).
 *
 * This decision used to live inline in `teamsWorkspaceView`, which made it
 * unreachable by a test: proving the auctioneer row, the player row and the
 * member row each needed a browser, a live auction and a seeded grant. The
 * rule is now a pure function and the matrix below is asserted exhaustively;
 * the SERIALIZATION is proved end-to-end for the row that matters most — a
 * rival bidder's purse, in e2e/live-auction.spec.ts.
 *
 * The rows, from the RN-1 plan:
 *
 *   organizer / staff  every registration: name, phone, role, fee, notes
 *   auctioneer         the pool: name, role, base price. NO phones, no fees
 *   team owner         own squad in full; never a rival's remaining purse
 *   player             own entry; the published pool
 *   member (viewer)    what the public sees
 *
 * Note what does NOT appear on the right-hand side: `auction.conduct`, and
 * membership. Conduct is narrow on purpose (core/capabilities) — running the
 * night is not a licence to read the club's registrant list or its books — and
 * membership buys identity and counts and nothing else, which matters because
 * `acceptOwnerJoin` makes every rival bidder a member.
 */
export function workspaceSightFor(caps: {
  /** `competition.manage` — running the season IS money authority over it. */
  canManage: boolean;
  /** `settlement.view` — keeping its books. */
  canSettle: boolean;
  /** `registration.review` — the capability /registrations itself is gated on. */
  canReview: boolean;
  /** `auction.conduct` — deliberately buys NEITHER. */
  canConduct: boolean;
}): TeamsWorkspaceOptions {
  return {
    // The same two answers the season overview gives, so one season cannot
    // report its money two ways: running it, or keeping its books.
    money: caps.canManage || caps.canSettle,
    // Squad names and phone numbers are registration data wherever they are
    // rendered; /registrations is gated on `registration.review`, so is this.
    roster: caps.canManage || caps.canReview,
  };
}

export interface TeamsWorkspaceOptions {
  /**
   * Money sight: `competition.manage` (running the season is money authority
   * over its auction) or `settlement.view` (the books). Mirrors DA-13 on the
   * season overview so one season cannot answer the question two ways.
   */
  money: boolean;
  /**
   * Roster sight: `competition.manage` or `registration.review` — the same
   * capability that governs /registrations, which is where these names and
   * phone numbers otherwise live.
   */
  roster: boolean;
  /**
   * `competition.manage`: may type in the results of an auction held outside
   * the app (0105). Omitted → false.
   */
  manage?: boolean;
}

export interface TeamRosterRow {
  registrationId: string;
  name: string | null;
  /** Nullable since 0062 — an email-anchored account has no phone. */
  phone: string | null;
  /** Typed on the registration while phone codes were off (0129) — NOT verified. */
  contactPhone: string | null;
  /** The shown photo, signed only with recorded consent (DPDP §5); null → initials mark. */
  photoUrl: string | null;
  role: string | null;
  /** Paise paid at auction; null for a pre-signed/icon slot with no hammer price. ABSENT without money sight. */
  buyPrice?: number | null;
  isIcon: boolean;
  isCaptain: boolean;
  isRetained: boolean;
  /**
   * The price typed for a player placed by hand (paise, null = none given).
   * Present only while results are being entered by hand, for an organiser.
   */
  handPrice?: number | null;
}

export interface TeamCard {
  id: string;
  name: string;
  shortName: string | null;
  color: string | null;
  logoUrl: string | null;
  /** The non-bidding staff name the organizer saved, or null. */
  coachName: string | null;
  /** Whoever holds this team's paddle, else whoever accepted its owner invite. */
  ownerName: string | null;
  squadFilled: number;
  /** Squad cap — auction configuration, gated with the money it belongs to. */
  squadMax?: number | null;
  /** Paise spent across the roster. Money-gated. */
  spent?: number;
  /** Paise the team started with (purse per team). Money-gated. */
  purseTotal?: number;
  /** 0–100, or null when no purse is configured. Money-gated. */
  usedPct?: number | null;
  /** Money-gated: naming the dearest buy names a hammer outcome. */
  topBuyName?: string | null;
  /** Paise the dearest buy went for. Money-gated with its name. */
  topBuyPrice?: number | null;
  /** Sorted by buy price, dearest first; pre-signed (null price) last. Roster-gated. */
  roster?: TeamRosterRow[];
}

export interface TeamsWorkspace {
  teamFormation?: CompetitionSummary["teamFormation"];
  competitionName: string;
  /**
   * The season's roles, in the pack's order, as plain {key,label} pairs.
   *
   * The roster's role tally sorted by `REGISTRATION_ROLES` and labelled with
   * `roleLabel`, both of which are cricket's — a comment beside the sort even
   * said "the pack declares the order" while using the wrong pack's.
   */
  roles: { key: string; label: string }[];
  /** The pack's optional player details — the export offers them as columns. */
  sportAttributes: { key: string; label: string }[];
  teams: TeamCard[];
  /** Purse per team (paise); 0 when no auction is configured. Money-gated. */
  purseTotal?: number;
  squadMax?: number | null;
  approvedPlayers: number;
  /**
   * Where the purse and squad rules were set, so the figure has a provenance
   * the screen can link to. Null before an auction exists.
   */
  /**
   * Results of an auction held outside the app (0105), for an organiser:
   * `open` while the season has no auction in the app and players can be
   * placed by hand; `published` once those results were published. Omitted
   * otherwise.
   */
  handEntry?: "open" | "published";
  /**
   * 0110: `imported` — the season said up front its auction is held outside
   * the app. The Teams tab is then where results are typed in, and must not
   * send the organiser to "Create the auction" (which refuses such a season).
   */
  auctionSource: CompetitionSummary["auctionSource"];
  /**
   * The purse an earlier auction set up here declared (paise), for the
   * "points each team started with" box when typed-in results are published:
   * a club that switched a scheduled auction to offline results already told
   * us the number. Null when there was none.
   */
  suggestedPurse?: number | null;
  rulesSource: {
    auctionExists: boolean;
    locked: boolean;
    /**
     * The night is over (completed / reconciled / abandoned).
     *
     * The Teams tab derived "no auction" and "not allowed" and never asked what
     * STATE the auction was in, so it kept offering "Invite owner" after
     * settlement — the click then failed with the engine's "This auction has
     * ended." A blocked state, derived like the other two.
     */
    finished: boolean;
  } | null;
}

export async function teamsWorkspace(
  db: Db,
  competition: CompetitionSummary,
  options: TeamsWorkspaceOptions,
): Promise<TeamsWorkspace> {
  const [teams, stats, auctionRows, rosterRows] = await Promise.all([
    teamsOf(db, competition.id),
    registrationStats(db, competition.id),
    db
      .select({
        id: auctions.id,
        status: auctions.status,
        config: auctions.config,
        enteredByHand: auctions.enteredByHand,
      })
      .from(auctions)
      // An aborted auction is no auction: the one-real-auction index (0029)
      // and `publishResultsByHand` both ignore it, and so must the Teams tab —
      // otherwise aborting a scheduled night to type the results in instead
      // left hand entry shut for good.
      .where(
        and(
          eq(auctions.competitionId, competition.id),
          isRealAuction(),
          ne(auctions.status, "abandoned"),
        ),
      )
      .limit(1),
    // Everyone approved and placed on a squad. The names and phones are read
    // here but only LEAVE this function when `options.roster` says they may.
    db
      .select({
        registrationId: registrations.id,
        teamId: registrations.teamId,
        role: registrations.role,
        isIcon: registrations.isIcon,
        isCaptain: registrations.isCaptain,
        isRetained: registrations.isRetained,
        name: shownName,
        phone: people.phone,
        contactPhone: registrations.contactPhone,
        photoKey: shownPhotoKey,
        photoConsentAt: shownPhotoConsentAt,
        handPrice: registrations.offlinePrice,
      })
      .from(registrations)
      .innerJoin(people, eq(people.id, registrations.personId))
      .where(
        and(
          eq(registrations.competitionId, competition.id),
          eq(registrations.status, "approved"),
          isNotNull(registrations.teamId),
        ),
      ),
  ]);

  const auction = auctionRows[0];
  const rules = auction !== undefined ? rulesOf(auction.config) : null;
  const purseTotal = rules?.pursePerTeam ?? 0;
  // Squad bounds on a hand-entered auction only hold the squads that exist —
  // no rule was set, so there is no cap to show.
  const squadMax = auction?.enteredByHand === true ? null : (rules?.squadMax ?? null);
  const handEntry =
    options.manage !== true ||
    (competition.teamFormation !== undefined && competition.teamFormation !== "auction")
      ? undefined
      : auction === undefined
        ? ("open" as const)
        : auction.enteredByHand
          ? ("published" as const)
          : undefined;

  // registrationId → buy price, from the resolved lots (the only place a hammer
  // price lives). Pre-signed players never appear here and stay priceless.
  const priceByReg = new Map<string, number>();
  const ownerByTeam = new Map<string, string>();
  if (auction !== undefined) {
    const [lots, paddleHolders, invited] = await Promise.all([
      resolvedLots(db, auction.id),
      // DA-32: the owner of a team is whoever HOLDS ITS PADDLE. The card used to
      // ask `auction_owner_invites` only, so a season whose owners had already
      // claimed their paddles — the normal end state, and what the demo data is
      // — rendered every card as ownerless while two people were bidding.
      db
        .select({
          teamId: paddles.teamId,
          name: people.name,
          phone: people.phone,
          email: people.email,
        })
        .from(paddles)
        .innerJoin(people, eq(people.id, paddles.personId))
        .where(and(eq(paddles.auctionId, auction.id), isNull(paddles.releasedAt)))
        .orderBy(asc(paddles.paddleNumber)),
      db
        .select({
          teamId: auctionOwnerInvites.teamId,
          name: people.name,
          phone: people.phone,
          email: people.email,
        })
        .from(auctionOwnerInvites)
        .innerJoin(people, eq(people.id, auctionOwnerInvites.acceptedBy))
        .where(
          and(
            eq(auctionOwnerInvites.auctionId, auction.id),
            isNotNull(auctionOwnerInvites.acceptedBy),
          ),
        ),
    ]);
    for (const lot of lots) {
      if (lot.status === "sold" && lot.registrationId !== null && lot.soldPrice !== null) {
        priceByReg.set(lot.registrationId, lot.soldPrice);
      }
    }
    // Invites first, paddles second — the paddle wins where both exist.
    //
    // THE NAME IS NOT THE OWNERSHIP. The name gate fires AFTER an invitation is
    // accepted (the acceptance redirects into /onboarding), so there is a real
    // window — and for anyone who closes the tab there, a permanent one — in
    // which a team has an accepted owner holding a ₹20L purse and no name. This
    // loop used to drop those rows, and the card then read "No owner yet",
    // which is the one sentence that makes an organizer mint a second link on
    // auction night. The cockpit has always shown the phone; this now agrees.
    //
    // But the fallback is a CONTACT: `personLabel` becomes the phone or email
    // when no name is set, and this card renders for every member — rival
    // owners included. Contacts leave only with `options.roster`, the same gate
    // the squad's phones already use; everyone else learns the team HAS an
    // owner, which is the fact that stops a second link being minted.
    for (const owner of [...invited, ...paddleHolders]) {
      const label = options.roster
        ? personLabel(owner)
        : owner.name?.trim() || "Owner (name not set)";
      ownerByTeam.set(owner.teamId, label);
    }
  }

  const rosterByTeam = new Map<string, TeamRosterRow[]>();
  for (const row of rosterRows) {
    if (row.teamId === null) {
      continue;
    }
    const list = rosterByTeam.get(row.teamId) ?? [];
    list.push({
      registrationId: row.registrationId,
      name: row.name,
      phone: row.phone,
      contactPhone: row.contactPhone,
      photoUrl: consentedPhotoUrl(row, (key) => storage.readUrl(key)),
      role: row.role,
      ...(options.money ? { buyPrice: priceByReg.get(row.registrationId) ?? null } : {}),
      isIcon: row.isIcon,
      isCaptain: row.isCaptain,
      isRetained: row.isRetained,
      ...(handEntry === "open" ? { handPrice: row.handPrice } : {}),
    });
    rosterByTeam.set(row.teamId, list);
  }

  const cards: TeamCard[] = teams.map((team) => {
    // Sorted from `priceByReg`, never from the (possibly omitted) `buyPrice`
    // key — the order must not depend on what this viewer is allowed to see.
    const roster = (rosterByTeam.get(team.id) ?? []).sort(
      (a, b) => (priceByReg.get(b.registrationId) ?? -1) - (priceByReg.get(a.registrationId) ?? -1),
    );
    const spent = roster.reduce((sum, row) => sum + (priceByReg.get(row.registrationId) ?? 0), 0);
    const topBuy = roster.find((row) => priceByReg.has(row.registrationId)) ?? null;
    return {
      id: team.id,
      name: team.name,
      shortName: team.shortName,
      color: team.primaryColor,
      logoUrl: team.logoUrl,
      coachName: team.coachName,
      ownerName: ownerByTeam.get(team.id) ?? null,
      squadFilled: roster.length,
      ...(options.money
        ? {
            squadMax,
            spent,
            purseTotal,
            usedPct: purseTotal > 0 ? Math.round((spent / purseTotal) * 100) : null,
            topBuyName: topBuy?.name ?? null,
            topBuyPrice: topBuy === null ? null : (priceByReg.get(topBuy.registrationId) ?? null),
          }
        : {}),
      ...(options.roster ? { roster } : {}),
    };
  });

  // Dearest squads first — the same "purse used" order the design sorts by.
  // Without money sight there is no spend to rank by, so the grid is
  // alphabetical. Either way the name breaks every tie, so the order is total
  // and the grid renders the same on every load.
  cards.sort((a, b) =>
    options.money && (b.spent ?? 0) !== (a.spent ?? 0)
      ? (b.spent ?? 0) - (a.spent ?? 0)
      : a.name.localeCompare(b.name),
  );

  return {
    competitionName: competition.name,
    teamFormation: competition.teamFormation ?? "auction",
    sportAttributes: sportPackFor(competition.sport).attributes.map((attribute) => ({
      key: attribute.key,
      label: attribute.label,
    })),
    roles: sportPackFor(competition.sport).roles.values.map((value) => ({
      key: value.key,
      label: value.label,
    })),
    teams: cards,
    ...(options.money &&
    (competition.teamFormation === undefined || competition.teamFormation === "auction")
      ? { purseTotal, squadMax }
      : {}),
    approvedPlayers: stats.approved,
    ...(handEntry !== undefined ? { handEntry } : {}),
    auctionSource: competition.auctionSource,
    ...(handEntry === "open" ? { suggestedPurse: await suggestedPurseOf(db, competition.id) } : {}),
    // `createTeamAction` locks the team set the moment the auction leaves
    // `scheduled` (DA-07). The Teams tab now says so BEFORE the form, instead
    // of the server's refusal arriving as an error on the name field.
    rulesSource:
      auction === undefined
        ? null
        : {
            auctionExists: true,
            locked: auction.status !== "scheduled",
            finished:
              auction.status === "completed" ||
              auction.status === "reconciled" ||
              auction.status === "abandoned",
          },
  };
}

/** The newest real auction's declared purse, whatever became of it; null if none. */
async function suggestedPurseOf(db: Db, competitionId: string): Promise<number | null> {
  const [row] = await db
    .select({ config: auctions.config })
    .from(auctions)
    .where(and(eq(auctions.competitionId, competitionId), isRealAuction()))
    .orderBy(desc(auctions.createdAt))
    .limit(1);
  const purse = row === undefined ? 0 : rulesOf(row.config).pursePerTeam;
  return purse > 0 ? purse : null;
}
