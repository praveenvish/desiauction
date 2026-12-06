// ABORT AFTER SALES, THEN RUN THE AUCTION AGAIN (audit 2026-12 ARCH-01).
//
// A sale writes the player's team onto their registration. Aborting the night
// leaves it there on purpose (doc 39: abandoning releases nothing). But when a
// new auction is created, the aborted night's sales no longer count: a player
// the second night left unsold still sat on the team that bought them in the
// first. Creating the new auction now clears those placements.
import { createAuction } from "@desiauction/auction";
import { DEFAULT_AUCTION_CONFIG, type AuctionConfig } from "@desiauction/core";
import { auditLog, lots, newId, registrations } from "@desiauction/db";
import { eq, inArray } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, sql } from "../db.js";
import { AuctionEngine } from "../engine-core.js";
import { seedRoom, teardownRoom, type Room } from "./room-fixture.js";

const logger = pino({ level: "silent" });
const CONFIG: AuctionConfig = {
  ...DEFAULT_AUCTION_CONFIG,
  squadMin: 1,
  timer: { initialSeconds: 600, extensionSeconds: 15 },
};
const engine = new AuctionEngine({ db, logger, onSnapshot: () => undefined });
let room: Room;

beforeAll(async () => {
  room = await seedRoom(engine, CONFIG, { teams: 2, players: 4, label: "Rerun" });
});

afterAll(async () => {
  await teardownRoom(room);
  await sql.end();
});

function send(type: string, actor: string, payload = {}, conduct = false) {
  return engine.submit({
    commandId: newId(),
    auctionId: room.auctionId,
    type: type as never,
    actor,
    conduct,
    payload,
  });
}

async function teamsOf(ids: string[]) {
  const rows = await db
    .select({ id: registrations.id, teamId: registrations.teamId })
    .from(registrations)
    .where(inArray(registrations.id, ids));
  return new Map(rows.map((row) => [row.id, row.teamId]));
}

async function priceOf(id: string) {
  const [row] = await db
    .select({ price: registrations.offlinePrice })
    .from(registrations)
    .where(eq(registrations.id, id));
  return row?.price ?? null;
}

describe("ABORT AFTER SALES (ARCH-01)", () => {
  it("a new auction for the season clears the aborted night's sales from the team sheets", async () => {
    // Night 1: three players sold (teams 0, 1, 0), then the night is aborted.
    const sold: string[] = [];
    const buyers = [room.ownerIds[0], room.ownerIds[1], room.ownerIds[0]] as string[];
    for (const [i, owner] of buyers.entries()) {
      const lotId = room.lotIds[i] as string;
      expect((await send("OpenLot", room.organizerId, { lotId }, true)).accepted).toBe(true);
      const amount = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid;
      expect(
        (
          await send("PlaceBid", owner, {
            lotId,
            paddleId: room.paddleOf.get(owner),
            amountRaw: amount,
          })
        ).accepted,
      ).toBe(true);
      expect((await send("CloseLot", room.organizerId, { lotId }, true)).accepted).toBe(true);
      const [lot] = await db
        .select({ registrationId: lots.registrationId })
        .from(lots)
        .where(eq(lots.id, lotId));
      sold.push(lot?.registrationId as string);
    }
    expect(
      (await send("AbortAuction", room.organizerId, { reason: "start again" }, true)).accepted,
    ).toBe(true);
    // Abort itself releases nothing (doc 39): both still carry the buying team.
    const afterAbort = await teamsOf(sold);
    expect(afterAbort.get(sold[0] as string)).toBe(room.teamIds[0]);
    expect(afterAbort.get(sold[1] as string)).toBe(room.teamIds[1]);

    // The organiser places the second player by hand on the OTHER team: that
    // is a decision made after the abort, and it stays.
    await db
      .update(registrations)
      .set({ teamId: room.teamIds[0] })
      .where(eq(registrations.id, sold[1] as string));
    // Audit 2026-12 review: the third is placed by hand on the SAME team it was
    // sold to. Only the audit row (as `assignTeam` writes it) tells this apart
    // from the sale, and it must stay too.
    await db.insert(auditLog).values({
      id: newId(),
      actor: room.organizerId,
      action: "registration.team_assigned",
      scopeType: "org",
      scopeId: room.orgId,
      subject: sold[2] as string,
      meta: { teamId: room.teamIds[0] as string },
    });
    // A price typed for the first BEFORE its sale (no later hand row) goes
    // with the cleared placement rather than lingering on the player.
    await db
      .update(registrations)
      .set({ offlinePrice: 500_000 })
      .where(eq(registrations.id, sold[0] as string));

    // Night 2: created for the same season, with the full pool.
    const created = await createAuction(
      db,
      { id: room.compId, orgId: room.orgId, name: "Rerun night 2" },
      {
        ok: true,
        competitionId: room.compId,
        pool: room.regIds.map((registrationId) => ({ registrationId, basePriceBand: null })),
      },
      room.organizerId,
      CONFIG,
    );
    expect(created.ok).toBe(true);
    const afterCreate = await teamsOf(sold);
    expect(afterCreate.get(sold[0] as string), "a stale sale is still on the team sheet").toBe(
      null,
    );
    expect(await priceOf(sold[0] as string)).toBeNull();
    expect(afterCreate.get(sold[1] as string)).toBe(room.teamIds[0]);
    expect(afterCreate.get(sold[2] as string), "a same-team hand placement was cleared").toBe(
      room.teamIds[0],
    );
  });
});
