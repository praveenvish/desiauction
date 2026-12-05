"use server";

import { auctionView, ledgerOf, loadEvents, ownerBoard, snapshotRefs } from "@desiauction/auction";
import type { AuctionView, OwnerBoard } from "@desiauction/auction";
import { engineDiagnosticsSchema, type EngineDiagnostics } from "@desiauction/contracts";
import type {
  AuctionEventEnvelope,
  AuctionLedgerRow,
  AuctionStatus,
  SnapshotRefs,
} from "@desiauction/core";
import { roleOptions } from "@desiauction/core";
import { auctionOf } from "@desiauction/auction";
import {
  competitions,
  lots,
  organizations,
  paddles,
  teams,
  withTenantDb,
  type Db,
} from "@desiauction/db";
import { asc, eq } from "drizzle-orm";

import { currentSession } from "../auth/actions";
import { dbHandle, systemDb } from "../db";
import { ledgerRowMatches, type LedgerFilter } from "../../lib/ledger-filter";
import { ledgerOutcomes, type OutcomePass } from "../../lib/ledger-passes";
import { ledgerPlayers, type LedgerPlayers } from "../../lib/ledger-players";
import { storage } from "../media";
import { engineWsUrl } from "./engine-client";
import { fetchEngineDiagnostics, fetchEngineSnapshot } from "./engine-reads";
import { auctionMemberGate, liveGate, type PracticeRoom } from "./live-actions";
import { ownerAcceptancesOf } from "./owner-acceptances";
import {
  preSignedPlayers,
  resolvedLots,
  rulesOf,
  type AuctionRules,
  type PreSignedPlayer,
  type ResolvedLot,
  lotMediaOf,
  type LotMedia,
} from "./live-summary";

function inGateOrg<T>(
  gate: { personId: string; competition: { orgId: string } },
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  return withTenantDb(dbHandle, { personId: gate.personId, orgId: gate.competition.orgId }, fn);
}

// Conduct & ceremony read surfaces (M-IP4-3). Every view here is READ-ONLY:
// the cockpit seed, the AuctionLedger, the replay viewer's event feed, and the
// engine diagnostics proxy. Spectators get spectatorView and NOTHING else —
// no diagnostics, no audit, no owner data, no events.

/** The franchise identity columns, selected identically on every live surface. */
const TEAM_IDENTITY = {
  id: teams.id,
  name: teams.name,
  shortName: teams.shortName,
  primaryColor: teams.primaryColor,
  // The crest is published branding — it already renders on `/c/<slug>` — and
  // the hall screen is the one place a franchise most wants to be recognised.
  logoKey: teams.logoUrl,
};

/** Storage keys become signed URLs at the view boundary, never on the wire. */
function signCrests<T extends { logoKey: string | null }>(
  rows: T[],
): (Omit<T, "logoKey"> & { logoUrl: string | null })[] {
  return rows.map(({ logoKey, ...rest }) => ({
    ...rest,
    logoUrl: logoKey === null ? null : storage.readUrl(logoKey),
  }));
}

// NOT re-exported: a `export type { X }` here breaks the Turbopack dev build
// (see cockpit-panel.tsx). Consumers import it from ./owner-acceptances.
import type { OwnerAcceptance } from "./owner-acceptances";

export interface CockpitView {
  competition: { name: string; slug: string };
  /** The season's roles as plain {key,label} pairs — see SpectatorView.roles. */
  roles: { key: string; label: string }[];
  auctionId: string;
  auctionName: string;
  wsUrl: string;
  view: AuctionView;
  owners: OwnerBoard;
  /**
   * WHO actually accepted each owner link, and when.
   *
   * `ownerBoard` (packages/auction) returns `acceptedByName`, which the cockpit
   * rendered as the literal string "Owner" whenever the account had no name.
   * A stranger who opened a forwarded link therefore appeared as a row reading
   * "Owner" — indistinguishable from the legitimate owner of the same team,
   * with no phone number anywhere on the screen. The organizer is about to hand
   * one of them a paddle and money authority.
   *
   * The phone lives on `people` and is a web-tier read; the aggregate's view is
   * FENCED for this work, so the identity is joined on here and matched by
   * invite id.
   */
  ownerAcceptances: OwnerAcceptance[];
  teams: { id: string; name: string; shortName: string | null; primaryColor: string | null }[];
  viewer: { personId: string; canConduct: boolean; canOverride: boolean; canManage: boolean };
  /** Icons and retained players: on a squad, never in the pool. */
  preSigned: PreSignedPlayer[];
  resolved: ResolvedLot[];
  /**
   * Face, number and mark seed per lot — beside the snapshot, never on it (see
   * `SpectatorView.lotMedia`). The cockpit is projected in the hall as often as
   * it is read at a desk, so it takes the broadcast rule (consent and age).
   */
  lotMedia: Record<string, LotMedia>;
  rules: AuctionRules;
  /** The season's practice, when one is running (see `LiveAuctionView.practice`). */
  practice: PracticeRoom | null;
}

function emptyOwnerBoard(): OwnerBoard {
  return { invites: [], grants: [] };
}

/** The cockpit seed — conductors only (the organizer's control room). */
export async function cockpitView(slug: string): Promise<CockpitView | null> {
  const gate = await liveGate(slug, { room: true });
  if (gate === null || !gate.canConduct) {
    return null;
  }
  // A practice has no owner links of its own and no pre-signed squads: its
  // owners came from the real auction, and its squads start empty.
  const inPractice = gate.practice?.inPractice === true;
  const [view, owners, teamRows, preSigned, resolved, ownerAcceptances, lotMedia] = await inGateOrg(
    gate,
    (db) =>
      Promise.all([
        auctionView(db, gate.auction),
        inPractice ? Promise.resolve(emptyOwnerBoard()) : ownerBoard(db, gate.auction),
        db
          .select(TEAM_IDENTITY)
          .from(teams)
          .where(eq(teams.competitionId, gate.competition.id))
          .orderBy(asc(teams.name)),
        inPractice
          ? Promise.resolve([])
          : preSignedPlayers(db, gate.competition.id, (key) => storage.readUrl(key)),
        resolvedLots(db, gate.auction.id),
        inPractice
          ? Promise.resolve([])
          : ownerAcceptancesOf(db, gate.auction.id, gate.competition.orgId, {
              fullContact: gate.canManage,
            }),
        lotMediaOf(db, gate.auction.id, (key) => storage.readUrl(key)),
      ]),
  );
  return {
    competition: { name: gate.competition.name, slug: gate.competition.slug },
    roles: roleOptions(gate.competition.sport),
    auctionId: gate.auction.id,
    auctionName: gate.auction.name,
    // The conductor's board is the one audience that sees every purse.
    wsUrl: engineWsUrl(gate.auction.id, null),
    view,
    owners,
    ownerAcceptances,
    teams: teamRows,
    viewer: {
      personId: gate.personId,
      canConduct: gate.canConduct,
      canOverride: gate.canOverride,
      canManage: gate.canManage,
    },
    preSigned,
    resolved,
    lotMedia,
    rules: rulesOf(gate.auction.config),
    practice: gate.practice,
  };
}

export interface SpectatorView {
  competitionName: string;
  competitionSlug: string;
  /**
   * The season's roles, in the pack's order, as plain {key,label} pairs.
   *
   * The surfaces this view feeds — the projector board, the OBS overlay, the
   * spectator stage — all named a player's role through `roleLabel`, which is
   * `roleLabelIn(CRICKET, …)`. For any sport but cricket that fell back to the
   * key with its underscores swapped, so a football night read "midfielder" in
   * lower case on a wall.
   */
  roles: { key: string; label: string }[];

  auctionName: string;
  /**
   * DA-20: the auction's OWN state, so the surfaces above the socket stop
   * asserting "live". The document title on a settled auction read "Demo Cup
   * (settled) Auction — live"; the OG card, the WhatsApp share text and the
   * spectator's identity line all said the same thing on scheduled, completed
   * and abandoned nights. Every one of them was a constant, and the fact was
   * already sitting on the auction row this read already loads.
   */
  auctionStatus: AuctionStatus;
  /**
   * Who is running this and where. Already public on `/c/<slug>` — the stage
   * says "Watching live · <organizer> · <city>" so a guest arriving from a
   * forwarded link knows whose night this is, which the auction's own name
   * (usually "<Competition> Auction") does not tell them.
   */
  orgName: string | null;
  location: string | null;
  wsUrl: string;
  /** PX-6: resolved history for late joiners (spectator-safe by construction). */
  resolved: ResolvedLot[];
  /**
   * Franchise identity for the purse board — name, crest letters, colour.
   * Spectator-safe by the same argument as the snapshot: team names are already
   * broadcast on every lot, and a short name and a hex are published branding.
   * No person, no contact, no grant is reachable from here.
   */
  teams: {
    id: string;
    name: string;
    shortName: string | null;
    primaryColor: string | null;
    /** Signed crest URL. Signed here, never on the snapshot (see `lotMedia`). */
    logoUrl: string | null;
  }[];
  /**
   * The player's face and number for every lot, keyed by lot id — deliberately
   * NOT on the snapshot, whose bytes must stay identical across engine
   * instances for the determinism check. A signed URL expires; a hash must not
   * move. Photos are consent-gated (DPDP §5) exactly as on `/c/<slug>`.
   */
  lotMedia: Record<string, LotMedia>;
  /**
   * The locked rules. Already public — the auction lobby prints them as "Rules
   * of the night" — and the spectator needs the lot window to draw a countdown
   * that means anything.
   */
  rules: AuctionRules;
  /** Icons and retained players: on a squad, never in the pool. */
  preSigned: PreSignedPlayer[];
}

/**
 * Spectator mode (M-IP4-3): the AuctionSnapshot stream and NOTHING else. No
 * conduct flags, no teams-for-claiming, no diagnostics, no owner data — the
 * snapshot itself is already spectator-safe (names and numbers only).
 */
export async function spectatorView(slug: string): Promise<SpectatorView | null> {
  // MEMBERSHIP, not participation. This is the fallback for an UNPUBLISHED
  // auction, and watching your own club's private season is exactly what a
  // member should be able to do — the payload here carries no owner data,
  // no diagnostics and no commands. The live ROOM is gated harder (liveGate).
  const gate = await auctionMemberGate(slug);
  if (gate === null) {
    return null;
  }
  return spectatorViewOf(gate);
}

/**
 * THE VENUE BOARD, OPENED BY THE PEOPLE RUNNING THE NIGHT (UX-02, founder
 * decision D2). On a published season the board took the anonymous view first,
 * for everyone — so the organizer's own projector printed "sealed" over every
 * purse, the one number a hall follows most. A signed-in member who may conduct
 * this auction now gets the conductor's ticket, purses included; the public
 * link, and anyone else, keeps the sealed spectacle. Null (never a redirect)
 * for a guest, so the anonymous board still opens without a sign-in.
 */
export async function conductorBoardView(slug: string): Promise<SpectatorView | null> {
  if ((await currentSession()) === null) {
    return null;
  }
  const gate = await auctionMemberGate(slug);
  return gate === null || !gate.canConduct ? null : spectatorViewOf(gate);
}

async function spectatorViewOf(
  gate: NonNullable<Awaited<ReturnType<typeof auctionMemberGate>>>,
): Promise<SpectatorView> {
  const [resolved, teamRows, preSigned, lotMedia, orgRows] = await inGateOrg(gate, (db) =>
    Promise.all([
      resolvedLots(db, gate.auction.id),
      db
        .select(TEAM_IDENTITY)
        .from(teams)
        .where(eq(teams.competitionId, gate.competition.id))
        .orderBy(asc(teams.name)),
      preSignedPlayers(db, gate.competition.id, (key) => storage.readUrl(key)),
      lotMediaOf(db, gate.auction.id, (key) => storage.readUrl(key)),
      // Folded into the boundary the rest of this view already opened. It sat
      // one line outside it on the bypass pool for a name (audit PA-1 §10 P1-4);
      // `organizations` carries no RLS either way, so this is about there being
      // one fewer raw-pool reach to reason about, not about a leak.
      db
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, gate.competition.orgId))
        .limit(1),
    ]),
  );
  const [org] = orgRows;
  return {
    competitionName: gate.competition.name,
    competitionSlug: gate.competition.slug,
    roles: roleOptions(gate.competition.sport),
    auctionName: gate.auction.name,
    auctionStatus: gate.auction.status,
    orgName: org?.name ?? null,
    location: gate.competition.location,
    // A member watching is not a conductor: they receive their own teams'
    // money and nobody else's (P1-6).
    wsUrl: engineWsUrl(gate.auction.id, gate.canConduct ? null : gate.myTeamIds),
    resolved,
    teams: signCrests(teamRows),
    lotMedia,
    rules: rulesOf(gate.auction.config),
    preSigned,
  };
}

/**
 * PX-6 PUBLIC spectating (PX-1 S3 charter: the Stage is for the public).
 * Anonymous, visibility-gated exactly like the PX-5 public pages: an organizer
 * who PUBLISHED the competition has published its auction night. Unpublished
 * auctions keep the member-gated path. The snapshot stream itself is
 * spectator-safe by construction (auction-snapshot.ts); this read adds only
 * the same resolved history the snapshot's lastOutcome exposes lot by lot.
 */
export async function publicSpectatorView(slug: string): Promise<SpectatorView | null> {
  const [competition] = await systemDb
    .select({
      id: competitions.id,
      name: competitions.name,
      slug: competitions.slug,
      visibility: competitions.visibility,
      location: competitions.location,
      sport: competitions.sport,
      orgName: organizations.name,
    })
    .from(competitions)
    .innerJoin(organizations, eq(organizations.id, competitions.orgId))
    .where(eq(competitions.slug, slug))
    .limit(1);
  if (competition === undefined || competition.visibility !== "public") {
    return null;
  }
  const auction = await auctionOf(systemDb, competition.id);
  if (auction === null) {
    return null;
  }
  const [resolved, teamRows, preSigned, lotMedia] = await Promise.all([
    resolvedLots(systemDb, auction.id),
    systemDb
      .select(TEAM_IDENTITY)
      .from(teams)
      .where(eq(teams.competitionId, competition.id))
      .orderBy(asc(teams.name)),
    preSignedPlayers(systemDb, competition.id, (key) => storage.readUrl(key)),
    lotMediaOf(systemDb, auction.id, (key) => storage.readUrl(key)),
  ]);
  return {
    competitionName: competition.name,
    roles: roleOptions(competition.sport),
    competitionSlug: competition.slug,
    auctionName: auction.name,
    auctionStatus: auction.status,
    orgName: competition.orgName,
    location: competition.location,
    // Anonymous spectators get the spectacle, never the money.
    wsUrl: engineWsUrl(auction.id, []),
    teams: signCrests(teamRows),
    lotMedia,
    resolved,
    rules: rulesOf(auction.config),
    preSigned,
  };
}

export interface LedgerView {
  competition: { name: string; slug: string };
  auctionName: string;
  rows: readonly AuctionLedgerRow[];
  /** Every row the fold produced; `rows` is the current page (DA-30). */
  totalRows: number;
  /** The filter this page was read with — the caller's, or the default below. */
  filter: LedgerFilter;
  /** Rows the filter kept, across every page. */
  filteredRows: number;
  page: number;
  totalPages: number;
  generationMs: number;
  /**
   * Faces for the ledger's Lot column, keyed by LOT NUMBER — the one lot key a
   * ledger row carries (core's `AuctionLedgerRow` is a certified fold and stays
   * free of media). Same rule and seed as the live room's `lotMedia`.
   */
  faces: Record<string, { registrationId: string; photoUrl: string | null }>;
  /**
   * Which pass each outcome row on THIS page was (see ledger-passes.ts),
   * keyed by seq — folded over the whole log, so a re-run reads the same on
   * any page. Only outcome rows appear.
   */
  passes: Record<number, OutcomePass>;
  /** Lots + re-runs, so the header can say what "48 results" is made of. */
  outcomes: { lots: number; sold: number; unsold: number; reRuns: number };
  /** One entry per lot, folded from the whole log (the Players reading). */
  players: LedgerPlayers;
  /** Row counts behind each reading's tab, across every page. */
  readingCounts: Record<LedgerFilter, number>;
  /** Team colour by team name, for the Players reading's dots and chips. */
  teamColors: Record<string, string | null>;
  /** The auction is over: the Players reading is its default. */
  finished: boolean;
}

/**
 * The AuctionLedger — the canonical operational record, regenerated from the
 * immutable event log on every read (a projection can never diverge from
 * history). Conduct-gated: the ledger is the audit/dispute surface.
 */
/** DA-30: 214 rows served 900 KB of HTML, and it grows with the auction.
 * Not exported: a "use server" module may only export async functions. */
const LEDGER_PAGE_SIZE = 100;

export async function ledgerView(
  slug: string,
  page = 1,
  /** null = no choice made: a finished auction opens on its results, a live one on everything. */
  requested: LedgerFilter | null = null,
): Promise<LedgerView | null> {
  const gate = await liveGate(slug);
  if (gate === null || !gate.canConduct) {
    return null;
  }
  const start = performance.now();
  const [all, lotNumbers, media, teamRows] = await inGateOrg(gate, (db) =>
    Promise.all([
      ledgerOf(db, gate.auction),
      db
        .select({ lotId: lots.id, lotNumber: lots.lotNumber })
        .from(lots)
        .where(eq(lots.auctionId, gate.auction.id)),
      lotMediaOf(db, gate.auction.id, (key) => storage.readUrl(key)),
      db
        .select({ name: teams.name, color: teams.primaryColor })
        .from(paddles)
        .innerJoin(teams, eq(teams.id, paddles.teamId))
        .where(eq(paddles.auctionId, gate.auction.id)),
    ]),
  );
  const teamColors: Record<string, string | null> = {};
  for (const team of teamRows) {
    teamColors[team.name] = team.color;
  }
  const faces: LedgerView["faces"] = {};
  for (const { lotId, lotNumber } of lotNumbers) {
    const face = media[lotId];
    if (face !== undefined) {
      faces[lotNumber] = { registrationId: face.registrationId, photoUrl: face.photoUrl };
    }
  }
  // The fold stays whole — the ledger's guarantee is that it regenerates from
  // the event log — and only the RENDER is bounded. A 500-lot auction would
  // otherwise ship several megabytes to a browser that shows thirty rows.
  // The filter chooses which rows are PAGED, never which are folded.
  const finished =
    gate.auction.status === "completed" ||
    gate.auction.status === "reconciled" ||
    gate.auction.status === "abandoned";
  // A finished night opens on its players; a live one on everything.
  const filter = requested ?? (finished ? "players" : "all");
  // The Players reading pages no log rows: it is the fold below.
  const kept =
    filter === "players"
      ? []
      : filter === "all"
        ? all
        : all.filter((row) => ledgerRowMatches(filter, row.result));
  const players = ledgerPlayers(all);
  const readingCounts: Record<LedgerFilter, number> = {
    players: players.players.length,
    results: all.filter((row) => ledgerRowMatches("results", row.result)).length,
    bids: all.filter((row) => ledgerRowMatches("bids", row.result)).length,
    all: all.length,
  };
  const totalPages = Math.max(1, Math.ceil(kept.length / LEDGER_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), totalPages);
  const offset = (current - 1) * LEDGER_PAGE_SIZE;
  const rows = kept.slice(offset, offset + LEDGER_PAGE_SIZE);
  const outcomes = ledgerOutcomes(all);
  const passes: Record<number, OutcomePass> = {};
  for (const row of rows) {
    const pass = outcomes.bySeq.get(row.seq);
    if (pass !== undefined) {
      passes[row.seq] = pass;
    }
  }
  return {
    competition: { name: gate.competition.name, slug: gate.competition.slug },
    auctionName: gate.auction.name,
    rows,
    passes,
    outcomes: {
      lots: outcomes.lots,
      sold: outcomes.sold,
      unsold: outcomes.unsold,
      reRuns: outcomes.reRuns,
    },
    totalRows: all.length,
    filter,
    filteredRows: kept.length,
    page: current,
    totalPages,
    generationMs: performance.now() - start,
    faces,
    players,
    readingCounts,
    teamColors,
    finished,
  };
}

export interface ReplayViewerData {
  competition: { name: string; slug: string };
  auctionName: string;
  events: AuctionEventEnvelope[];
  refs: SnapshotRefs;
  /** The engine's CURRENT canonical snapshot bytes (comparison target). */
  engineSerialized: string | null;
  /** Faces keyed by lot id, beside the fold and never inside it (see `SpectatorView.lotMedia`). */
  lotMedia: Record<string, LotMedia>;
  /** Franchise identity — name, short name, colour, crest — for the teams in colour. */
  teams: SpectatorView["teams"];
  /** The season's role words, so the card says "Batter", not `batter`. */
  roles: { key: string; label: string }[];
}

/** The replay viewer's feed — pure inputs for a client-side visual fold. */
export async function replayViewerData(slug: string): Promise<ReplayViewerData | null> {
  const gate = await liveGate(slug);
  if (gate === null || !gate.canConduct) {
    return null;
  }
  const [events, refs, engineSerialized, lotMedia, teamRows] = await inGateOrg(gate, (db) =>
    Promise.all([
      loadEvents(db, gate.auction.id),
      snapshotRefs(db, gate.auction),
      fetchEngineSnapshot(gate.auction.id),
      lotMediaOf(db, gate.auction.id, (key) => storage.readUrl(key)),
      db
        .select(TEAM_IDENTITY)
        .from(teams)
        .where(eq(teams.competitionId, gate.competition.id))
        .orderBy(asc(teams.name)),
    ]),
  );
  return {
    competition: { name: gate.competition.name, slug: gate.competition.slug },
    auctionName: gate.auction.name,
    events,
    refs,
    engineSerialized,
    lotMedia,
    teams: signCrests(teamRows),
    roles: roleOptions(gate.competition.sport),
  };
}

export type DiagnosticsResult =
  | { ok: true; diagnostics: EngineDiagnostics }
  | { ok: false; reason: "engine_unreachable" | "not_authorized" | "invalid_response" };

/** The recovery dashboard's feed — a conduct-gated proxy to the engine. */
export async function engineDiagnosticsAction(slug: string): Promise<DiagnosticsResult> {
  const gate = await liveGate(slug, { room: true });
  if (gate === null || !gate.canConduct) {
    return { ok: false, reason: "not_authorized" };
  }
  const raw = await fetchEngineDiagnostics(gate.auction.id);
  if (raw === null) {
    return { ok: false, reason: "engine_unreachable" };
  }
  const parsed = engineDiagnosticsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_response" };
  }
  return { ok: true, diagnostics: parsed.data };
}
