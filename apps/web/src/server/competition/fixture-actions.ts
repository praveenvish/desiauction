"use server";

import { outsideWindowMessage } from "../../lib/fixture-window";
import {
  addDays,
  parseFixtureCsv,
  parseScoreField,
  roleLabelIn,
  sportPackFor,
  type FixtureStatus,
  type ResultOutcome,
} from "@desiauction/core";
import { organizations, withTenantDb, type Db } from "@desiauction/db";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { currentSession } from "../auth/actions";
import { dbHandle } from "../db";
import { logger } from "../logger";
import { can } from "../orgs/authz";
import { orgsFor } from "../orgs/orgs";
import { acrossOrgs, asPerson } from "../tenant";
import { resolveMemberCompetition } from "./resolve";
import { notifyFixtureChanged, notifySchedulePublished } from "./fixture-notify";
import { announceChampion, finaleState, type FinaleState } from "./season-finale";
import {
  seasonAwardComputation,
  persistSeasonAwards,
  seasonAwardDisplay,
} from "../insights/season";
import { fixtureSnapshot } from "./fixtures";
import type { InsightFilter } from "../insights/sample";
import { canCompetition, requireCompetitionCapability } from "./authz";
import {
  isResultOutcome,
  lobbyParticipantsOf,
  recordFixtureResult,
  recordLobbyResult,
  resultsOf,
  standingsOf,
  type LobbyParticipantRow,
  type LobbyResultEntry,
  type StandingsView,
} from "./results";
import { teamsOf, type CompetitionSummary, type TeamSummary } from "./competitions";
import { seasonPlayIn, type SeasonPlay } from "./season-play";
import {
  cancelFixture,
  completeFixture,
  competitionConflicts,
  createFixture,
  createLobbyFixture,
  discardDrafts,
  editFixture,
  generateFixtures,
  previewGeneration,
  publishAllScheduled,
  publishFixture,
  rescheduleFixture,
  scheduleAllDrafts,
  scheduleFixture,
  startFixture,
  type FixtureMutationResult,
  type FixturePatch,
  type GenerateInput,
  type GeneratePreview,
  type LabelledConflict,
  type LobbyFixtureInput,
  type ManualFixtureInput,
} from "./fixture-aggregate";
import { commitFixtureImport, importDryRun } from "./fixture-import";
import {
  competitionTimeline,
  fixtureDayCounts,
  fixtureOfCompetition,
  fixtureStats,
  fixtureTimeline,
  nextFixture,
  nowWallClock,
  organizerSchedule,
  queryFixtures,
  upcomingFixtures,
  PUBLIC_FIXTURE_STATUSES,
  type FixturePage,
  type FixtureSnapshot,
  type FixtureSort,
  type FixtureStats,
  type FixtureTimelineEntry,
  type NextFixture,
  type OrganizerFixture,
} from "./fixtures";
import { scheduleSnapshot, serializeScheduleCsv } from "./schedule-snapshot";
import { DAYS_SHOWN, focusStart, weekStrip, type WeekStrip } from "./schedule-week";
import { formOf, nextOf, type FormLetter, type TeamNext } from "./standings-form";
import { lineupFixtures, lineupSides, type LineupSide } from "./lineups";
import { lineupSidesFor } from "./lineup-access";
import { ownedTeamIdsOn } from "./team-ownership";
import { lineupAnnounceStates, type LineupAnnounceState } from "./lineup-announce";
import {
  activeGroundsOf,
  createGround,
  createVenue,
  setGroundStatus,
  venuesOf,
  type GroundOption,
  type VenueSummary,
} from "./venues";
import { tenantOfPerson } from "../request-cache";

// Fixtures & venues internal RPC (M-IP3-3). The one gate pattern: session →
// tenant → capability → aggregate. Routes never touch scheduling rules — every
// decision is core's; every mutation is the FixtureAggregate's.
//
// PRP-1 §1 tenant wiring: slug resolution runs on the system pool (the
// membership join is the gate — competitions carries an org-arm-only policy);
// gated work runs inside withTenantDb boundaries. The cross-org organizer
// schedule strip is a membership-joined union and stays on the system pool.

async function requireSession() {
  const session = await currentSession();
  if (session === null) {
    redirect("/login");
  }
  return session;
}

function inCompetitionOrg<T>(
  personId: string,
  competition: { orgId: string },
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  return withTenantDb(dbHandle, { personId, orgId: competition.orgId }, fn);
}

/**
 * Tell a team about its matches after the response (email programme PR11).
 * Best effort: the fixture is saved whatever becomes of the notice, and a
 * failure is logged, never shown to the organizer as their action failing.
 */
function afterNotify(
  personId: string,
  competition: { id: string; orgId: string },
  what: string,
  fn: (db: Db) => Promise<unknown>,
): void {
  after(async () => {
    try {
      await inCompetitionOrg(personId, competition, fn);
    } catch (error) {
      logger().warn({ err: error, competitionId: competition.id }, what);
    }
  });
}

/** Resolve competition + require fixture.manage — every fixture mutation's gate. */
async function fixtureGate(
  slug: string,
): Promise<
  { ok: true; personId: string; competition: CompetitionSummary } | { ok: false; error: string }
> {
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return { ok: false, error: "Not available." };
  }
  try {
    await inCompetitionOrg(session.personId, competition, (db) =>
      requireCompetitionCapability(
        db,
        session.personId,
        { orgId: competition.orgId, competitionId: competition.id },
        "fixture.manage",
      ),
    );
  } catch {
    return { ok: false, error: "You can't manage fixtures here." };
  }
  return { ok: true, personId: session.personId, competition };
}

/**
 * A refusal has to name what it refused. "A team is booked twice at once" sends
 * an organizer hunting through 240 fixtures; the conflict already knows which
 * two, so say which two.
 */
function conflictMessages(conflicts: LabelledConflict[]): string {
  const first = conflicts[0];
  const head = first === undefined ? "Scheduling conflict." : first.summary;
  return conflicts.length > 1 ? `${head} (+${String(conflicts.length - 1)} more)` : head;
}

function mutationError(result: Exclude<FixtureMutationResult, { ok: true }>): string {
  switch (result.reason) {
    case "conflicts":
      return conflictMessages(result.conflicts);
    case "not_found":
      return "That fixture is not available.";
    case "guard_failed":
      return "Set a kickoff and a ground first.";
    case "invalid_input":
      return "Check the kickoff and duration.";
    case "illegal_transition":
      return "That step isn't available for this fixture.";
  }
}

// --- Venue management (org-scoped) ---------------------------------------------

export interface VenuesView {
  org: { id: string; name: string; slug: string };
  venues: VenueSummary[];
  viewer: { canManage: boolean };
}

export async function venuesView(orgSlug: string): Promise<VenuesView | null> {
  const session = await requireSession();
  const org = await tenantOfPerson(session.personId, orgSlug);
  if (org === null) {
    return null;
  }
  return withTenantDb(dbHandle, { personId: session.personId, orgId: org.id }, async (db) => {
    const [list, canManage] = await Promise.all([
      venuesOf(db, org.id),
      can(db, session.personId, { scopeType: "org", scopeId: org.id }, "venue.manage"),
    ]);
    return { org, venues: list, viewer: { canManage } };
  });
}

async function venueGate(
  orgSlug: string,
): Promise<{ ok: true; personId: string; orgId: string } | { ok: false; error: string }> {
  const session = await requireSession();
  const org = await tenantOfPerson(session.personId, orgSlug);
  if (org === null) {
    return { ok: false, error: "Not available." };
  }
  const allowed = await withTenantDb(
    dbHandle,
    { personId: session.personId, orgId: org.id },
    (db) => can(db, session.personId, { scopeType: "org", scopeId: org.id }, "venue.manage"),
  );
  if (!allowed) {
    return { ok: false, error: "You can't manage venues here." };
  }
  return { ok: true, personId: session.personId, orgId: org.id };
}

function inOrg<T>(personId: string, orgId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  return withTenantDb(dbHandle, { personId, orgId }, fn);
}

export async function createVenueAction(
  orgSlug: string,
  name: string,
  address: string,
  city: string,
): Promise<{ ok: boolean; error?: string }> {
  const gate = await venueGate(orgSlug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inOrg(gate.personId, gate.orgId, (db) =>
    createVenue(db, gate.orgId, gate.personId, name, address, city),
  );
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "duplicate_name"
          ? "A venue with that name already exists."
          : "Give the venue a name of at least 3 characters.",
    };
  }
  return { ok: true };
}

export async function createGroundAction(
  orgSlug: string,
  venueId: string,
  input: {
    name: string;
    surface: string;
    capacity?: number;
    floodlights: boolean;
    indoor: boolean;
  },
): Promise<{ ok: boolean; error?: string }> {
  const gate = await venueGate(orgSlug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inOrg(gate.personId, gate.orgId, (db) =>
    createGround(db, gate.orgId, venueId, gate.personId, input),
  );
  if (!result.ok) {
    const message = {
      invalid_name: "Give the ground a name of at least 3 characters.",
      duplicate_name: "A ground with that name already exists at this venue.",
      invalid_surface: "Choose a valid surface.",
      venue_not_found: "That venue is not available.",
    }[result.reason];
    return { ok: false, error: message };
  }
  return { ok: true };
}

export async function setGroundStatusAction(
  orgSlug: string,
  groundId: string,
  status: string,
): Promise<{ ok: boolean; error?: string }> {
  const gate = await venueGate(orgSlug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inOrg(gate.personId, gate.orgId, (db) =>
    setGroundStatus(db, gate.orgId, groundId, gate.personId, status),
  );
  return result.ok ? { ok: true } : { ok: false, error: "Could not update the ground." };
}

// --- Fixtures dashboard (server-driven) -------------------------------------------

export interface FixtureDashboardParams {
  status?: string;
  team?: string;
  ground?: string;
  q?: string;
  sort?: string;
  page?: string;
}

/** A non-empty string argument, as a server action must be sent one (SEC-N2). */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** A plain object argument (the views' filter params). */
function isRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
 * DA-13's shape, seventh occurrence. `canManage` decided which BUTTONS rendered
 * while the read model shipped the same payload to everyone, so a member with
 * zero grants received all 240 DRAFT fixtures, the whole pager and 120 conflict
 * items — an organizer's unfinished schedule and its problems, served to
 * someone who cannot act on any of it — plus `activeGroundsOf(orgId)`, every
 * ground the ORGANIZATION owns rather than the ones this season uses.
 *
 * The capability is resolved BEFORE the read and the keys are simply absent
 * without it (the `seasonOverviewView({ money })` shape): a key that is never
 * populated cannot leak through a component that forgets to check.
 */
export interface FixtureDashboard {
  /** The season's score components, as plain data for the client form. */
  scoreFields: readonly { key: string; label: string; help?: string }[];
  /**
   * HOW MANY SIDES THIS SEASON'S FIXTURES HAVE.
   *
   * `duel` is two — a home and an away, which every sport here assumed until
   * battle royale. `lobby` is many: one match, up to a hundred squads, no
   * home and no away. The panel needs it before it can draw either the create
   * form or a fixture row, because "A vs B" is not a sentence about a lobby.
   */
  fixtureShape: "duel" | "lobby";
  /** What this season's sport calls things — plain data, so it may cross. */
  terms: {
    participant: readonly [string, string];
    squad: string;
    fixture: string;
    ground: string;
  };
  competition: CompetitionSummary;
  /** Where to create venues and grounds — the activation path, as a link. */
  orgSlug: string;
  stats: FixtureStats;
  page: FixturePage;
  /** The match being played now, else the next to come, else one overdue. */
  next: NextFixture | null;
  teams: TeamSummary[];
  /** Absent without fixture.manage — the org's ground inventory is not public. */
  grounds?: GroundOption[];
  /** Absent without fixture.manage — an unfinished schedule's problems. */
  conflicts?: LabelledConflict[];
  /**
   * Recorded results for the fixtures on this page, keyed by fixture.
   *
   * Carried so a row can show its score, and so the panel can name the matches
   * that were played and never scored — the state a season quietly accumulates
   * and nothing else surfaces.
   */
  results: Record<
    string,
    {
      outcome: ResultOutcome;
      score: { home?: Record<string, number>; away?: Record<string, number> } | null;
    }
  >;
  viewer: { canManage: boolean };
}

const VALID_STATUS = new Set<FixtureStatus>([
  "draft",
  "scheduled",
  "published",
  "in_progress",
  "completed",
  "cancelled",
]);
const VALID_SORT = new Set<FixtureSort>(["kickoff", "kickoff_desc", "number", "round"]);
const PAGE_SIZE = 25;

export async function fixtureDashboard(
  slug: string,
  params: FixtureDashboardParams,
): Promise<FixtureDashboard | null> {
  // Refused like any bad request, not a TypeError (SEC-N2).
  if (!isText(slug) || !isRecord(params)) {
    return null;
  }
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return null;
  }
  const scope = { orgId: competition.orgId, competitionId: competition.id };
  const pageNum = Number.parseInt(params.page ?? "1", 10);
  return inCompetitionOrg(session.personId, competition, async (db) => {
    // The gate runs FIRST; every read below is shaped by its answer.
    const canManage = await canCompetition(db, session.personId, scope, "fixture.manage");
    const visible = canManage ? undefined : PUBLIC_FIXTURE_STATUSES;
    const [orgSlug, stats, page, teamList, groundList, conflicts, resultMap, next] =
      await Promise.all([
        orgSlugOf(db, competition.orgId),
        fixtureStats(db, competition.id, visible),
        queryFixtures(db, competition.id, {
          ...(visible !== undefined ? { visible } : {}),
          ...(params.status !== undefined && VALID_STATUS.has(params.status as FixtureStatus)
            ? { status: params.status as FixtureStatus }
            : {}),
          ...(params.team !== undefined && params.team !== "" ? { teamId: params.team } : {}),
          ...(params.ground !== undefined && params.ground !== ""
            ? { groundId: params.ground }
            : {}),
          ...(params.q !== undefined && params.q !== "" ? { search: params.q } : {}),
          sort: (VALID_SORT.has(params.sort as FixtureSort)
            ? params.sort
            : "kickoff") as FixtureSort,
          page: Number.isFinite(pageNum) && pageNum > 0 ? pageNum : 1,
          pageSize: PAGE_SIZE,
        }),
        teamsOf(db, competition.id),
        canManage ? activeGroundsOf(db, competition.orgId) : Promise.resolve(undefined),
        canManage ? competitionConflicts(db, competition) : Promise.resolve(undefined),
        resultsOf(db, competition.id),
        nextFixture(db, competition.id, nowWallClock(), visible),
      ]);
    return {
      competition,
      orgSlug,
      stats,
      page,
      next,
      teams: teamList,
      ...(groundList !== undefined ? { grounds: groundList } : {}),
      ...(conflicts !== undefined ? { conflicts } : {}),
      terms: sportPackFor(competition.sport).terms,
      fixtureShape: sportPackFor(competition.sport).fixtureShape ?? "duel",
      scoreFields: sportPackFor(competition.sport).result.scoreFields.map((field) => ({
        key: field.key,
        label: field.entry?.label ?? field.label,
        ...(field.entry?.help !== undefined ? { help: field.entry.help } : {}),
      })),
      results: Object.fromEntries(
        [...resultMap.entries()].map(([fixtureId, row]) => [
          fixtureId,
          // The scoreline in the season's own shape — the card renders it
          // through the pack rather than assuming runs.
          { outcome: row.outcome, score: row.score },
        ]),
      ),
      viewer: { canManage },
    };
  });
}

async function orgSlugOf(db: Db, orgId: string): Promise<string> {
  const [row] = await db
    .select({ slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return row?.slug ?? "";
}

// --- Aggregate operations (thin, gated pass-throughs) --------------------------------

const GENERATE_ERROR: Record<string, string> = {
  fixtures_exist: "Fixtures already exist — discard the drafts or cancel them before regenerating.",
  too_few_teams: "Add at least 2 teams first.",
  duplicate_team: "Team list has a duplicate.",
  no_grounds: "Pick at least one ground.",
  unknown_ground: "Pick grounds that belong to this organization.",
  invalid_start_date: "Pick a valid start date.",
  invalid_kickoff_times: "Kickoff times must be HH:MM.",
  invalid_duration: "Duration must be 1–1440 minutes.",
};

export async function generateFixturesAction(
  slug: string,
  input: GenerateInput,
): Promise<{ ok: boolean; created?: number; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    generateFixtures(db, gate.competition, gate.personId, input),
  );
  if (!result.ok) {
    if (result.reason === "conflicts") {
      return { ok: false, error: conflictMessages(result.conflicts) };
    }
    if (result.reason === "outside_window") {
      return { ok: false, error: outsideWindowMessage(result) };
    }
    return { ok: false, error: GENERATE_ERROR[result.reason] ?? "Could not generate." };
  }
  return { ok: true, created: result.created };
}

export async function createFixtureAction(
  slug: string,
  input: ManualFixtureInput,
): Promise<{ ok: boolean; number?: string; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    createFixture(db, gate.competition, gate.personId, input),
  );
  if (!result.ok) {
    const message = {
      invalid_input: "Check the teams, kickoff and duration.",
      unknown_team: "Pick two teams from this competition.",
      unknown_ground: "Pick a ground from this organization.",
    }[result.reason];
    return { ok: false, error: message };
  }
  return { ok: true, number: result.number };
}

/**
 * SCHEDULE A LOBBY — the create action for a sport with no home and no away.
 *
 * A separate action from `createFixtureAction` for the same reason the writer
 * is a separate function: the two shapes refuse different things, and the
 * sentences a user needs to read when refused are not the same sentences. "Pick
 * two teams from this competition" is nonsense advice to somebody who just
 * entered the same squad twice into a battle royale.
 */
export async function createLobbyAction(
  slug: string,
  input: LobbyFixtureInput,
): Promise<{ ok: boolean; number?: string; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    createLobbyFixture(db, gate.competition, gate.personId, input),
  );
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      invalid_input: "Pick between 2 and 100 squads, each one once, and check the kickoff.",
      unknown_team: "Every squad must be one of this competition's teams.",
      unknown_ground: "Pick a ground from this organization.",
    };
    return { ok: false, error: message[result.reason] };
  }
  return { ok: true, number: result.number };
}

export type FixtureLifecycleAction = "schedule" | "publish" | "start" | "complete" | "cancel";

export async function fixtureLifecycleAction(
  slug: string,
  fixtureId: string,
  action: FixtureLifecycleAction,
  cancelReason?: string,
): Promise<{ ok: boolean; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const { competition, personId } = gate;
  const { result, before } = await inCompetitionOrg(personId, competition, async (db) => {
    // What the match was, for a notice: a published match called off is news.
    const before = action === "cancel" ? await fixtureSnapshot(db, fixtureId) : null;
    const result: FixtureMutationResult = await {
      schedule: () => scheduleFixture(db, competition, fixtureId, personId),
      publish: () => publishFixture(db, competition, fixtureId, personId),
      start: () => startFixture(db, competition, fixtureId, personId),
      complete: () => completeFixture(db, competition, fixtureId, personId),
      cancel: () => cancelFixture(db, competition, fixtureId, personId, cancelReason),
    }[action]();
    return { result, before };
  });
  if (result.ok && action === "publish") {
    afterNotify(personId, competition, "fixture.schedule_notice_failed", async (db) => {
      const published = await fixtureSnapshot(db, fixtureId);
      const teamIds = [published?.homeTeamId, published?.awayTeamId].filter(
        (id): id is string => typeof id === "string",
      );
      // A lobby's squads are found by the notice itself; a duel names its two.
      return notifySchedulePublished(db, {
        competitionId: competition.id,
        ...(teamIds.length > 0 ? { teamIds } : {}),
      });
    });
  }
  if (
    result.ok &&
    action === "cancel" &&
    before !== null &&
    before.status === "published" &&
    before.kickoffAt !== null
  ) {
    const previousKickoff = before.kickoffAt;
    afterNotify(personId, competition, "fixture.change_notice_failed", (db) =>
      notifyFixtureChanged(db, {
        competitionId: competition.id,
        fixtureId,
        change: "cancelled",
        previousKickoff,
        previousGround: before.groundName ?? before.venueName,
        reason: cancelReason?.trim() || null,
      }),
    );
  }
  return result.ok ? { ok: true } : { ok: false, error: mutationError(result) };
}

export async function editFixtureAction(
  slug: string,
  fixtureId: string,
  patch: FixturePatch,
): Promise<{ ok: boolean; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    editFixture(db, gate.competition, fixtureId, gate.personId, patch),
  );
  return result.ok ? { ok: true } : { ok: false, error: mutationError(result) };
}

export async function rescheduleFixtureAction(
  slug: string,
  fixtureId: string,
  patch: FixturePatch,
): Promise<{ ok: boolean; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const { result, before } = await inCompetitionOrg(gate.personId, gate.competition, async (db) => {
    const before = await fixtureSnapshot(db, fixtureId);
    const result = await rescheduleFixture(db, gate.competition, fixtureId, gate.personId, patch);
    return { result, before };
  });
  // Only a PUBLISHED match was ever told to anyone; a scheduled one moving is
  // the organizer's draft.
  if (result.ok && before !== null && before.status === "published" && before.kickoffAt !== null) {
    const previousKickoff = before.kickoffAt;
    afterNotify(gate.personId, gate.competition, "fixture.change_notice_failed", async (db) => {
      const now = await fixtureSnapshot(db, fixtureId);
      if (now === null || (now.kickoffAt === previousKickoff && now.groundId === before.groundId)) {
        return null;
      }
      return notifyFixtureChanged(db, {
        competitionId: gate.competition.id,
        fixtureId,
        change: "moved",
        previousKickoff,
        previousGround: before.groundName ?? before.venueName,
        reason: null,
      });
    });
  }
  return result.ok ? { ok: true } : { ok: false, error: mutationError(result) };
}

/**
 * Bulk results say what happened. These actions returned `{ ok: true }`
 * unconditionally and the client toasted a fixed green "Schedule published" on
 * `ok` alone — so pressing Publish with ZERO fixtures reported success, and 240
 * fixtures with 240 skips reported the same success. The counts were always in
 * the result; they just never reached the sentence.
 */
export interface BulkFixtureResult {
  ok: boolean;
  applied?: number;
  skipped?: number;
  error?: string;
}

export async function scheduleAllAction(slug: string): Promise<BulkFixtureResult> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    scheduleAllDrafts(db, gate.competition, gate.personId),
  );
  return { ok: true, ...result };
}

export async function publishAllAction(slug: string): Promise<BulkFixtureResult> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    publishAllScheduled(db, gate.competition, gate.personId),
  );
  if (result.applied > 0) {
    afterNotify(gate.personId, gate.competition, "fixture.schedule_notice_failed", (db) =>
      notifySchedulePublished(db, { competitionId: gate.competition.id }),
    );
  }
  return { ok: true, ...result };
}

/** Cancel every draft — the undo for a generation the organizer didn't want. */
export async function discardDraftsAction(slug: string): Promise<BulkFixtureResult> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    discardDrafts(db, gate.competition, gate.personId),
  );
  return { ok: true, ...result };
}

/** What Generate would write, before it writes it. No mutation. */
export async function previewGenerationAction(
  slug: string,
  input: GenerateInput,
): Promise<{ ok: true; preview: GeneratePreview } | { ok: false; error: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    previewGeneration(db, gate.competition, input),
  );
  if (result.ok) {
    return { ok: true, preview: result.preview };
  }
  return {
    ok: false,
    error:
      result.reason === "outside_window"
        ? outsideWindowMessage(result)
        : (GENERATE_ERROR[result.reason] ?? "Could not plan a schedule."),
  };
}

export async function fixtureTimelineAction(
  slug: string,
  fixtureId: string,
): Promise<FixtureTimelineEntry[]> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return [];
  }
  return inCompetitionOrg(gate.personId, gate.competition, (db) =>
    fixtureTimeline(db, gate.competition.id, fixtureId),
  );
}

// --- The Matches screen ----------------------------------------------------------------

export interface ScheduleViewParams {
  /** The first of the seven days to show (YYYY-MM-DD); by default, two days back. */
  date?: string;
  team?: string;
  ground?: string;
  /** A fixture number: searches the whole season rather than one week. */
  q?: string;
  /** The fixture open in the side panel (its id). */
  match?: string;
}

type ResultShape = {
  outcome: ResultOutcome;
  score: { home?: Record<string, number>; away?: Record<string, number> } | null;
};

/**
 * ONE SCREEN FOR THE SCHEDULE (2026-09-27). List, Calendar, Match day and
 * Lineups were four faces of the same matches; this is the one read behind the
 * screen that replaced them: one week of matches grouped by day, the day strip
 * above it, and the one match open in the side panel with its lineups and
 * score.
 *
 * Same gate as the dashboard, resolved before any read: without
 * `fixture.manage` only the public statuses are read, and the grounds,
 * conflicts, lineups and the unscored worklist are absent keys, not hidden
 * ones.
 */
export interface ScheduleView {
  scoreFields: FixtureDashboard["scoreFields"];
  fixtureShape: FixtureDashboard["fixtureShape"];
  terms: FixtureDashboard["terms"];
  competition: CompetitionSummary;
  orgSlug: string;
  stats: FixtureStats;
  next: NextFixture | null;
  /**
   * The season's next match to come, even beyond the week — `next` prefers a
   * match in progress, so a stale one hid Sunday's (census 16).
   */
  upcoming: FixtureSnapshot | null;
  teams: TeamSummary[];
  grounds?: GroundOption[];
  conflicts?: LabelledConflict[];
  today: string;
  week: WeekStrip;
  /** "week" shows the week's days; "search" is a season-wide fixture-number search. */
  mode: "week" | "search";
  /** The week's matches (or the search's), kickoff order. */
  rows: FixtureSnapshot[];
  /** Matches with no date yet — they belong to no day. */
  undated: FixtureSnapshot[];
  /** More matched than one screen holds (search mode only). */
  truncated: boolean;
  results: Record<string, ResultShape>;
  /** Manage only: played matches with no score — anywhere in the season. */
  outstanding?: FixtureSnapshot[];
  /** Manage only: players saved per side, per two-sided match; null = not saved. */
  lineups?: Record<string, { home: number | null; away: number | null }>;
  selected: {
    fixture: FixtureSnapshot;
    /**
     * Two-sided matches only: both sides for the organizer, the viewer's own
     * side for a team owner, absent for anyone else.
     */
    sides?: LineupSide[];
    announce?: Record<string, LineupAnnounceState>;
  } | null;
  viewer: { canManage: boolean };
}

const ROWS_SHOWN = 100;

export async function scheduleView(
  slug: string,
  params: ScheduleViewParams,
): Promise<ScheduleView | null> {
  if (!isText(slug) || !isRecord(params)) {
    return null;
  }
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return null;
  }
  const scope = { orgId: competition.orgId, competitionId: competition.id };
  const now = nowWallClock();
  const today = now.slice(0, 10);
  const team = params.team ?? "";
  const ground = params.ground ?? "";
  const search = (params.q ?? "").trim();
  return inCompetitionOrg(session.personId, competition, async (db) => {
    const canManage = await canCompetition(db, session.personId, scope, "fixture.manage");
    // An owner picks their own side's lineup (founder, 2026-09-29) — and sees
    // that side only: a rival's squad stays theirs (canSeeRoster).
    const ownedTeams = canManage ? [] : await ownedTeamIdsOn(db, session.personId, competition.id);
    const visible = canManage ? undefined : PUBLIC_FIXTURE_STATUSES;
    const narrow = {
      ...(visible !== undefined ? { visible } : {}),
      ...(team !== "" ? { teamId: team } : {}),
      ...(ground !== "" && canManage ? { groundId: ground } : {}),
    };
    const days = await fixtureDayCounts(db, competition.id, narrow);
    const start = focusStart({ requested: params.date, today, days });
    const mode = search !== "" ? "search" : "week";
    const [
      orgSlug,
      stats,
      page,
      undatedPage,
      teamList,
      groundList,
      conflicts,
      resultMap,
      next,
      completedPage,
      lineupList,
      picked,
      [upcoming = null],
    ] = await Promise.all([
      orgSlugOf(db, competition.orgId),
      fixtureStats(db, competition.id, visible),
      queryFixtures(db, competition.id, {
        ...narrow,
        ...(mode === "search" ? { search } : { from: start, to: addDays(start, DAYS_SHOWN - 1) }),
        sort: "kickoff",
        page: 1,
        pageSize: ROWS_SHOWN,
      }),
      mode === "search"
        ? Promise.resolve(null)
        : queryFixtures(db, competition.id, {
            ...narrow,
            undated: true,
            sort: "number",
            page: 1,
            pageSize: ROWS_SHOWN,
          }),
      teamsOf(db, competition.id),
      canManage ? activeGroundsOf(db, competition.orgId) : Promise.resolve(undefined),
      canManage ? competitionConflicts(db, competition) : Promise.resolve(undefined),
      resultsOf(db, competition.id),
      nextFixture(db, competition.id, now, visible),
      canManage
        ? queryFixtures(db, competition.id, {
            status: "completed",
            sort: "kickoff",
            page: 1,
            pageSize: ROWS_SHOWN,
          })
        : Promise.resolve(null),
      canManage || ownedTeams.length > 0
        ? lineupFixtures(db, competition.id)
        : Promise.resolve(null),
      params.match !== undefined && params.match !== ""
        ? fixtureOfCompetition(db, competition.id, params.match, visible)
        : Promise.resolve(null),
      upcomingFixtures(db, competition.id, now, visible, 1),
    ]);
    const pack = sportPackFor(competition.sport);
    /*
     * A played match with no score. A duel's score is a `fixture_results` row;
     * a lobby writes none — it is scored when every squad in it is placed.
     */
    const outstanding =
      completedPage === null
        ? undefined
        : completedPage.rows.filter((row) =>
            row.homeTeamId === null
              ? row.squadCount === 0 || row.placedCount < row.squadCount
              : !resultMap.has(row.id),
          );
    let selected: ScheduleView["selected"] = null;
    if (picked !== null) {
      const lineupFixture = lineupList?.find((entry) => entry.id === picked.id);
      const ownsASide =
        lineupFixture !== undefined &&
        (ownedTeams.includes(lineupFixture.home.id) || ownedTeams.includes(lineupFixture.away.id));
      if (
        (canManage || ownsASide) &&
        lineupFixture !== undefined &&
        picked.status !== "cancelled"
      ) {
        const sides = lineupSidesFor(await lineupSides(db, competition.id, lineupFixture), {
          canManage,
          ownedTeams,
        }).map((side) => ({
          ...side,
          players: side.players.map((player) => ({
            ...player,
            role: player.role === null ? null : roleLabelIn(pack, player.role),
          })),
        }));
        selected = {
          fixture: picked,
          sides,
          announce: await lineupAnnounceStates(lineupFixture, sides),
        };
      } else {
        selected = { fixture: picked };
      }
    }
    return {
      competition,
      orgSlug,
      stats,
      next,
      upcoming,
      teams: teamList,
      ...(groundList !== undefined ? { grounds: groundList } : {}),
      ...(conflicts !== undefined ? { conflicts } : {}),
      terms: pack.terms,
      fixtureShape: pack.fixtureShape ?? "duel",
      scoreFields: pack.result.scoreFields.map((field) => ({
        key: field.key,
        label: field.entry?.label ?? field.label,
        ...(field.entry?.help !== undefined ? { help: field.entry.help } : {}),
      })),
      today,
      week: weekStrip(start, days),
      mode,
      rows: page.rows,
      undated: undatedPage?.rows ?? [],
      truncated: page.total > page.rows.length,
      results: Object.fromEntries(
        [...resultMap.entries()].map(([fixtureId, row]) => [
          fixtureId,
          { outcome: row.outcome, score: row.score },
        ]),
      ),
      ...(outstanding !== undefined ? { outstanding } : {}),
      ...(lineupList !== null && canManage
        ? {
            lineups: Object.fromEntries(
              lineupList.map((entry) => [entry.id, entry.recorded] as const),
            ),
          }
        : {}),
      selected,
      viewer: { canManage },
    };
  });
}

/** The organizer schedule strip on /competitions (across every org they belong to). */
export async function organizerScheduleView(): Promise<OrganizerFixture[]> {
  const session = await requireSession();
  /*
   * ONE BOUNDARY PER CLUB, then merged — never one query over every club on the
   * bypass pool. Each club contributes its own next ten; the merged list is
   * re-sorted on the same (kickoff, seq) key the query uses and cut to ten, so
   * the strip shows exactly what the single cross-club query used to.
   */
  const LIMIT = 10;
  const from = nowWallClock();
  const orgs = await asPerson(session.personId, (db) => orgsFor(db, session.personId));
  const perOrg = await acrossOrgs(
    session.personId,
    orgs.map((org) => org.id),
    (db) => organizerSchedule(db, session.personId, from, LIMIT),
  );
  return perOrg
    .flat()
    .sort((a, b) => (a.kickoffAt ?? "9999").localeCompare(b.kickoffAt ?? "9999") || a.seq - b.seq)
    .slice(0, LIMIT);
}

// --- CSV import (validate → preview → commit) + export --------------------------------

export interface FixtureImportPreview {
  validCount: number;
  errors: { line: number; message: string }[];
}

/** Validate only — shape in core, name resolution against the DB. No writes. */
export async function fixtureImportPreviewAction(
  slug: string,
  csv: string,
): Promise<FixtureImportPreview> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { validCount: 0, errors: [{ line: 1, message: gate.error }] };
  }
  const parsed = parseFixtureCsv(csv);
  const dbErrors =
    parsed.errors.length > 0
      ? []
      : await inCompetitionOrg(gate.personId, gate.competition, (db) =>
          importDryRun(db, gate.competition, parsed.rows),
        );
  const errors = [...parsed.errors, ...dbErrors];
  return { validCount: errors.length === 0 ? parsed.rows.length : 0, errors };
}

/** Re-validate and commit atomically. Refuses any file with errors. */
export async function fixtureImportCommitAction(
  slug: string,
  csv: string,
): Promise<{
  ok: boolean;
  imported?: number;
  error?: string;
  errors?: { line: number; message: string }[];
}> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const parsed = parseFixtureCsv(csv);
  if (parsed.errors.length > 0) {
    return {
      ok: false,
      error: `Fix ${String(parsed.errors.length)} row error(s) before importing.`,
    };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    commitFixtureImport(db, gate.competition, gate.personId, parsed.rows),
  );
  if (!result.ok) {
    const first = result.errors[0];
    return {
      ok: false,
      error:
        first === undefined
          ? "Nothing was imported."
          : `Line ${String(first.line)}: ${first.message}${result.errors.length > 1 ? ` (+${String(result.errors.length - 1)} more)` : ""}`,
      errors: result.errors,
    };
  }
  return { ok: true, imported: result.imported };
}

/**
 * Export authorization = fixture.manage. The CSV is a pure serialization of the
 * ScheduleSnapshot — exports never read mutable fixture entities (M-IP3-4).
 */
export async function exportFixturesAction(
  slug: string,
): Promise<{ ok: true; csv: string; filename: string } | { ok: false; error: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const snapshot = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    scheduleSnapshot(db, gate.competition),
  );
  return {
    ok: true,
    csv: serializeScheduleCsv(snapshot),
    filename: `${gate.competition.slug}-fixtures.csv`,
  };
}

// --- Results and standings ------------------------------------------------------------
//
// A fixture could be scheduled, published, started and marked `completed` while
// the product recorded nothing about how it went. Everything below exists so a
// season has an answer to "who won" and "who is top".

export interface StandingsPageView {
  readonly competition: CompetitionSummary;
  readonly standings: StandingsView;
  /** Colour and crest per team, for the table's team tiles. */
  readonly teams: readonly TeamSummary[];
  /** Last five results per team, oldest first (two-sided seasons only). */
  readonly form: Record<string, FormLetter[]>;
  /** Each team's match being played now, else its next one to come. */
  readonly next: Record<string, TeamNext>;
  readonly viewer: { canManage: boolean };
}

/**
 * The table. Public to anyone who can see the competition — a league table that
 * only officers can read is not a league table.
 */
export async function standingsView(slug: string): Promise<StandingsPageView | null> {
  // Called as an action with no slug it answered "Functions cannot be passed
  // directly to Client Components" instead of refusing (SEC-N2).
  if (!isText(slug)) {
    return null;
  }
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return null;
  }
  return inCompetitionOrg(session.personId, competition, async (db) => {
    const [canManage, standings] = await Promise.all([
      canCompetition(
        db,
        session.personId,
        { orgId: competition.orgId, competitionId: competition.id },
        "fixture.manage",
      ),
      standingsOf(db, competition.id),
    ]);
    // The teams' colours and crests, for the table's team tiles; the season's
    // matches for form and next — only what this viewer may see of them.
    const [teams, timeline, resultMap] = await Promise.all([
      teamsOf(db, competition.id),
      competitionTimeline(db, competition.id, canManage ? undefined : PUBLIC_FIXTURE_STATUSES),
      resultsOf(db, competition.id),
    ]);
    const outcomes = new Map([...resultMap.entries()].map(([id, row]) => [id, row.outcome]));
    return {
      competition,
      standings,
      teams,
      form: Object.fromEntries(formOf(timeline, outcomes)),
      next: Object.fromEntries(nextOf(timeline, nowWallClock())),
      viewer: { canManage },
    };
  });
}

/**
 * A SEASON SO FAR, for the tournament page's edition card: the table and the
 * matches (live, next, latest results) from the one `seasonPlayIn` read the
 * public page and Reports use, plus each team's form. Member-gated like the
 * table; only published matches, so a draft fixture never reads as "next".
 */
export interface SeasonSoFarView {
  readonly play: SeasonPlay;
  readonly form: Record<string, FormLetter[]>;
}

export async function seasonSoFarView(slug: string): Promise<SeasonSoFarView | null> {
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return null;
  }
  return inCompetitionOrg(session.personId, competition, async (db) => {
    const [play, timeline, resultMap] = await Promise.all([
      seasonPlayIn(db, competition),
      competitionTimeline(db, competition.id, PUBLIC_FIXTURE_STATUSES),
      resultsOf(db, competition.id),
    ]);
    const outcomes = new Map([...resultMap.entries()].map(([id, row]) => [id, row.outcome]));
    return { play, form: Object.fromEntries(formOf(timeline, outcomes)) };
  });
}

/**
 * Record or amend a result.
 *
 * THE SCORE ARRIVES AS THE SCORER TYPED IT, keyed by the season's own score
 * components — `{ home: { runs, wickets, balls }, away: … }` in cricket,
 * `{ home: { goals } }` in football — and is parsed HERE, at the edge, by the
 * pack. That is deliberate: cricket's `balls` is written "18.3" and stored as
 * 111, and the function that knows so cannot cross into a client component.
 * `ballsOf` still refuses `.6` rather than folding it to the next over —
 * somebody typing 4.6 has made a mistake, and reading it as 5.0 buries that in
 * a number nobody re-checks.
 */
export async function recordResultAction(
  slug: string,
  fixtureId: string,
  input: {
    outcome: string;
    /** Raw text per score component, exactly as the scorer typed it. */
    home?: Record<string, string>;
    away?: Record<string, string>;
    method?: string;
    note?: string;
  },
): Promise<{ ok: boolean; error?: string | undefined; amended?: boolean | undefined }> {
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition === null) {
    return { ok: false, error: "Not available." };
  }
  const outcome = input.outcome;
  if (!isResultOutcome(outcome)) {
    return { ok: false, error: "Pick how the match ended." };
  }
  const pack = sportPackFor(competition.sport);
  /*
   * A component the scorer left blank is null and fine; one they filled in that
   * the pack cannot read is a mistake worth naming. The two are told apart by
   * comparing against what was GIVEN, not by a flag set inside the loop.
   */
  const given = (side?: Record<string, string>, key?: string): boolean =>
    (side?.[key ?? ""] ?? "").trim() !== "";
  const side = (raw?: Record<string, string>): Record<string, number | null> => {
    const out: Record<string, number | null> = {};
    for (const field of pack.result.scoreFields) {
      out[field.key] = given(raw, field.key)
        ? parseScoreField(pack, field.key, raw?.[field.key] ?? "")
        : null;
    }
    return out;
  };
  const fields = { homeScore: side(input.home), awayScore: side(input.away) };
  const unreadable = pack.result.scoreFields.some(
    (field) =>
      (given(input.home, field.key) && fields.homeScore[field.key] === null) ||
      (given(input.away, field.key) && fields.awayScore[field.key] === null),
  );
  if (unreadable) {
    // Named specifically, because "invalid input" on a multi-field form sends a
    // scorer hunting. The pack says which field has a written form worth
    // repeating (cricket's overs); every sport names its own fields.
    return { ok: false, error: `Check the ${scoreWords(pack)}.${entryHints(pack)}` };
  }

  return inCompetitionOrg(session.personId, competition, async (db) => {
    try {
      await requireCompetitionCapability(
        db,
        session.personId,
        { orgId: competition.orgId, competitionId: competition.id },
        "fixture.manage",
      );
    } catch {
      return { ok: false, error: "You can't record results for this competition." };
    }
    const result = await recordFixtureResult(db, {
      orgId: competition.orgId,
      fixtureId,
      actorId: session.personId,
      result: {
        outcome,
        ...fields,
        method: input.method?.trim() === "" ? null : (input.method ?? null),
        note: input.note?.trim() === "" ? null : (input.note ?? null),
      },
    });
    if (!result.ok) {
      const message: Record<typeof result.reason, string> = {
        scored_match:
          "This match has a live scorecard. Correct the scoring entries to change its result.",
        unknown_fixture: "That fixture is not in this competition.",
        not_played:
          "That match has not been played. Publish it, start it and complete it before recording a result.",
        impossible_score: `That score cannot be right — check the ${scoreWords(pack)}.`,
        winner_without_score:
          "A result with a winner needs both scores. Use 'no result' if the match did not finish.",
      };
      return { ok: false, error: message[result.reason] };
    }
    revalidatePath(`/seasons/${slug}/fixtures`);
    revalidatePath(`/seasons/${slug}/standings`);
    return { ok: true, amended: result.amended };
  });
}

/**
 * A SPORT'S SCORE, IN ITS OWN WORDS (multi-sport copy).
 *
 * The refusals above said "runs and wickets" and "overs are written like 18.3"
 * to every sport — a football scorer told to check wickets. The pack already
 * names its fields for the form, in the words the scorer types (`entry.label`,
 * so cricket says overs, not balls); the refusal reads the same list.
 */
function scoreWords(pack: ReturnType<typeof sportPackFor>): string {
  const words = pack.result.scoreFields.map((field) =>
    (field.entry?.label ?? field.label).toLowerCase(),
  );
  if (words.length === 0) {
    return "score";
  }
  const last = words.at(-1) ?? "";
  return words.length === 1 ? last : `${words.slice(0, -1).join(", ")} and ${last}`;
}

/** The pack's own hint for any field written differently from how it is stored. */
function entryHints(pack: ReturnType<typeof sportPackFor>): string {
  return pack.result.scoreFields
    .filter((field) => field.entry?.help !== undefined)
    .map(
      (field) =>
        ` ${field.entry?.label ?? field.label} are written like ${field.entry?.help ?? ""}.`,
    )
    .join("");
}

/**
 * THE SQUADS IN A LOBBY, fetched when the scorer opens one.
 *
 * Not carried on the dashboard: a season of lobbies is a season of squad lists,
 * and shipping every one of them to draw a form the scorer opens once is the
 * kind of read that makes a fixtures page slow for everybody. The dashboard
 * carries the COUNT; this fetches the names.
 */
export async function lobbyParticipantsAction(
  slug: string,
  fixtureId: string,
): Promise<readonly LobbyParticipantRow[]> {
  // The one caller is the scorer's results card, which records the lobby it
  // opens — so this reads under the capability that write needs (audit P3). A
  // member without it used to be handed every squad and score in the lobby.
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return [];
  }
  return inCompetitionOrg(gate.personId, gate.competition, (db) =>
    lobbyParticipantsOf(db, gate.competition.orgId, gate.competition.id, fixtureId),
  );
}

/**
 * RECORD A LOBBY — where every squad finished, and what it did there.
 *
 * The sibling of `recordResultAction`, and the same division of labour: the
 * scorer types text, the server parses it against the pack, and the pack's
 * bounds are the authority on whether a number is possible. Placements are
 * parsed here too — a blank one is the scorer's "not yet", which the writer
 * refuses as `incomplete` rather than silently filing a half-scored lobby.
 */
export async function recordLobbyResultAction(
  slug: string,
  fixtureId: string,
  placements: readonly { teamId: string; placement: string; score?: Record<string, string> }[],
): Promise<{ ok: boolean; error?: string | undefined; amended?: boolean | undefined }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const pack = sportPackFor(gate.competition.sport);
  const entries: LobbyResultEntry[] = [];
  for (const row of placements) {
    const place = Number.parseInt(row.placement.trim(), 10);
    if (!Number.isInteger(place)) {
      // A blank placement is not an error yet — it is a squad the scorer has
      // not reached. Dropped here, the writer sees a short list and says
      // `incomplete`, which names the actual problem: somebody is missing.
      continue;
    }
    const score: Record<string, number> = {};
    for (const field of pack.result.scoreFields) {
      const raw = (row.score?.[field.key] ?? "").trim();
      if (raw === "") {
        continue;
      }
      const parsed = parseScoreField(pack, field.key, raw);
      if (parsed === null) {
        return {
          ok: false,
          error: `Check the ${field.label.toLowerCase()} — that is not a number.`,
        };
      }
      score[field.key] = parsed;
    }
    entries.push({
      teamId: row.teamId,
      placement: place,
      ...(Object.keys(score).length > 0 ? { score } : {}),
    });
  }

  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    recordLobbyResult(db, {
      orgId: gate.competition.orgId,
      fixtureId,
      actorId: gate.personId,
      placements: entries,
    }),
  );
  if (!result.ok) {
    const message: Record<typeof result.reason, string> = {
      unknown_fixture: "That fixture is not in this competition.",
      not_a_lobby: "That fixture has two sides. Record it as a match, not a lobby.",
      not_played:
        "That match has not been played. Publish it, start it and complete it before recording a result.",
      incomplete: "Every squad in the lobby needs a placement before this can be saved.",
      invalid_placement: "Placements run from 1 upwards, and no squad can finish below the last.",
      scored_fixture: "This match has scoring history. Correct it in the scoring pad.",
      impossible_score: "One of those numbers is outside what this sport allows.",
    };
    return { ok: false, error: message[result.reason] };
  }
  revalidatePath(`/seasons/${slug}/fixtures`);
  revalidatePath(`/seasons/${slug}/standings`);
  return { ok: true, amended: result.amended };
}

/**
 * The season's end (email programme PR12): the final table and whether a
 * champion was named — for the people who run the season, and only once every
 * match is done or a champion is already named. Null otherwise.
 */
export async function finaleView(slug: string): Promise<FinaleState | null> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return null;
  }
  const state = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    finaleState(db, gate.competition.id),
  );
  return state.matchesDone || state.announced !== null ? state : null;
}

/** Name the champion and tell every team — once. */
export async function announceChampionAction(
  slug: string,
  teamId: string,
): Promise<{ ok: boolean; told?: number; error?: string }> {
  const gate = await fixtureGate(slug);
  if (!gate.ok) {
    return { ok: false, error: gate.error };
  }
  const result = await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    announceChampion(db, {
      competitionId: gate.competition.id,
      teamId,
      actorId: gate.personId,
    }),
  );
  if (!result.ok) {
    const message = {
      not_done: "Every match has to be played or called off first.",
      not_a_team: "That team isn't in this season.",
      already: "The champion has already been announced.",
      not_found: "Not available.",
    } as const;
    return { ok: false, error: message[result.reason] };
  }
  revalidatePath(`/seasons/${slug}`);
  return { ok: true, told: result.told };
}

/** Member-only canonical season awards, within the resolved tenant boundary. */
export async function seasonAwardsView(slug: string, filter: InsightFilter = {}) {
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (!competition) return null;
  return inCompetitionOrg(session.personId, competition, async (db) => {
    const computation = await seasonAwardComputation(db, competition.id);
    if (!computation) return null;
    const filtered = Object.keys(filter).length
      ? await seasonAwardComputation(db, competition.id, filter)
      : computation;
    if (!filtered) return null;
    const display = await seasonAwardDisplay(
      db,
      competition.id,
      computation.scorers.map((row) => row.personId),
    );
    const canManage = await canCompetition(
      db,
      session.personId,
      { orgId: competition.orgId, competitionId: competition.id },
      "fixture.manage",
    );
    return {
      competition: {
        id: competition.id,
        name: competition.name,
        slug: competition.slug,
        sport: competition.sport,
      },
      players: filtered.players,
      picks: computation.picks,
      awardPlayers: computation.players,
      scorers: computation.scorers,
      sixes: filtered.sixes,
      matchCount: filtered.matchCount,
      ...display,
      canManage,
    };
  });
}

/** Organizer-triggered computation shares the finale writer and durable defaults. */
export async function computeSeasonAwardsAction(slug: string) {
  const gate = await fixtureGate(slug);
  if (!gate.ok) return gate;
  await inCompetitionOrg(gate.personId, gate.competition, (db) =>
    persistSeasonAwards(db, gate.competition.id, gate.personId),
  );
  revalidatePath(`/seasons/${slug}/awards`);
  return { ok: true as const };
}

/** Kabaddi uses the same member tenant boundary with its own canonical statistics. */
export async function raidSeasonAwardsView(slug: string) {
  const session = await requireSession();
  const competition = await resolveMemberCompetition(session.personId, slug);
  if (competition?.sport !== "kabaddi") return null;
  return inCompetitionOrg(session.personId, competition, async (db) => {
    const { raidSeasonAwardComputation } = await import("../scoring/raid-season-awards");
    const computation = await raidSeasonAwardComputation(db, competition.id);
    if (!computation) return null;
    const display = await seasonAwardDisplay(db, competition.id);
    const canManage = await canCompetition(
      db,
      session.personId,
      { orgId: competition.orgId, competitionId: competition.id },
      "fixture.manage",
    );
    return {
      players: computation.players,
      picks: computation.picks,
      matchCount: computation.matchCount,
      ...display,
      canManage,
    };
  });
}
