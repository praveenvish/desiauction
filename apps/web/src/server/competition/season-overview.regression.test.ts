import { DEFAULT_AUCTION_CONFIG } from "@desiauction/core";
import {
  auctions,
  auditLog,
  createDb,
  lots,
  newId,
  people,
  registrations,
  teams,
  type DbHandle,
} from "@desiauction/db";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { env } from "../../env";
import { createOrg } from "../orgs/orgs";
import { purgeOrg } from "../test-support/purge-org";
import { createCompetition, type CompetitionSummary } from "./competitions";
import { seasonOverview } from "./season-overview";

/**
 * THE SEASON OVERVIEW'S AUCTION FIGURES (audit B review), against a real
 * database: the tile reads the NEWEST real auction (as `auctionOf` does), and
 * its denominator is the pool — approved players less the pre-signed — not
 * the lots resolved so far (UX-12).
 */

const handle: DbHandle = createDb(env.DATABASE_URL);
const db = handle.db;
const RUN = String(Date.now()).slice(-7);

const organizer = newId();
const players = [newId(), newId(), newId(), newId()];
const kings = newId();
let org = { id: "", name: "", slug: "" };
let season: CompetitionSummary;
let empty: CompetitionSummary;
const newest = newId();

beforeAll(async () => {
  await db.insert(people).values([
    { id: organizer, phone: `+9186${RUN}0`, name: "Priya Organizer" },
    ...players.map((id, index) => ({
      id,
      phone: `+9186${RUN}${String(index + 1)}`,
      name: `Player ${String(index + 1)}`,
    })),
  ]);
  org = await createOrg(db, organizer, `Overview Club ${RUN}`);
  const dates = { location: "Malad", startsOn: "2031-10-01", endsOn: "2031-10-30" };
  season = await createCompetition(db, org.id, organizer, {
    sport: "cricket",
    name: `Overview League ${RUN}`,
    ...dates,
  });
  empty = await createCompetition(db, org.id, organizer, {
    sport: "cricket",
    name: `Overview Empty ${RUN}`,
    ...dates,
  });
  await db.insert(teams).values({
    id: kings,
    orgId: org.id,
    competitionId: season.id,
    name: "Kings",
    createdBy: organizer,
  });
  const registrationIds = players.map(() => newId());
  const approved = (competitionId: string) =>
    players.map((personId, index) => ({
      id: competitionId === season.id ? (registrationIds[index] ?? newId()) : newId(),
      orgId: org.id,
      competitionId,
      personId,
      role: "batter",
      status: "approved" as const,
      // The first player is the Kings' icon: pre-signed, never in the pool.
      ...(index === 0 ? { teamId: kings, isIcon: true } : {}),
    }));
  await db.insert(registrations).values([...approved(season.id), ...approved(empty.id)]);

  // An OLDER abandoned auction inserted first, so an unordered read meets it
  // first; then the season's current one.
  const base = {
    orgId: org.id,
    competitionId: season.id,
    config: DEFAULT_AUCTION_CONFIG,
    createdBy: organizer,
  };
  await db.insert(auctions).values({
    ...base,
    id: newId(),
    name: "Old night",
    status: "abandoned",
    createdAt: new Date(Date.now() - 86_400_000),
  });
  await db.insert(auctions).values({ ...base, id: newest, name: "The night", status: "live" });
  await db.insert(lots).values({
    id: newId(),
    orgId: org.id,
    auctionId: newest,
    registrationId: registrationIds[1] ?? "",
    lotNumber: "L001",
    seq: 1,
    basePrice: 100_000,
    status: "unsold",
  });
});

afterAll(async () => {
  const ids = [organizer, ...players];
  await purgeOrg(db, org.id);
  await db.delete(auditLog).where(inArray(auditLog.actor, ids));
  await db.delete(people).where(inArray(people.id, ids));
  await handle.sql.end();
});

describe("the season overview's auction tile", () => {
  it("reads the newest real auction, not whichever row comes first", async () => {
    const view = await seasonOverview(db, season, { money: true });
    expect(view.auctionStatus).toBe("live");
    expect(view.auctionLive).toBe(true);
  });

  it("counts sold over the pool: approved players less the pre-signed", async () => {
    const view = await seasonOverview(db, season, { money: true });
    expect(view.lotsSold).toBe(0);
    expect(view.lotsTotal).toBe(1);
    expect(view.poolSize).toBe(3);
  });

  it("uses the approved count as the pool before any auction exists", async () => {
    const view = await seasonOverview(db, empty, { money: true });
    expect(view.auctionStatus).toBeNull();
    expect(view.poolSize).toBe(4);
  });
});
