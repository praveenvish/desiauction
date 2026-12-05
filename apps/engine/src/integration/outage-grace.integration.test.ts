// THE OUTAGE PAUSE, AT THE EDGES (audit 2026-12 review of ARCH-02).
//
// An engine back 300 ms before a lot's deadline was "running" when it passed,
// and sold the player to the pre-outage leader with the room still
// reconnecting. A lot already on the clock at load whose deadline falls within
// the grace (10 s) now pauses too. A lot the running engine opened never does,
// and the grace counts from when the auction was LOADED, so a lazy load long
// after boot (rehydration failed) is covered as well.
//
// Real time, short clocks: the aggregate stamps deadlines with the wall clock.
import { loadEvents } from "@desiauction/auction";
import { DEFAULT_AUCTION_CONFIG, type AuctionConfig } from "@desiauction/core";
import { lots, newId } from "@desiauction/db";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, sql } from "../db.js";
import { AuctionEngine, ENGINE_ACTOR } from "../engine-core.js";
import { seedRoom, teardownRoom, type Room } from "./room-fixture.js";

const logger = pino({ level: "silent" });
const CONFIG: AuctionConfig = {
  ...DEFAULT_AUCTION_CONFIG,
  squadMin: 1,
  timer: { initialSeconds: 4, extensionSeconds: 1 },
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const newEngine = (): AuctionEngine =>
  new AuctionEngine({ db, logger, onSnapshot: () => undefined });

let room: Room;
const first = newEngine();

beforeAll(async () => {
  room = await seedRoom(first, CONFIG, { teams: 2, players: 3, label: "Grace" });
});

afterAll(async () => {
  await teardownRoom(room);
  await sql.end();
});

function send(engine: AuctionEngine, type: string, actor: string, payload = {}, conduct = false) {
  return engine.submit({
    commandId: newId(),
    auctionId: room.auctionId,
    type: type as never,
    actor,
    conduct,
    payload,
  });
}

async function openWithBid(engine: AuctionEngine, lotIndex: number): Promise<number> {
  const lotId = room.lotIds[lotIndex] as string;
  const owner = room.ownerIds[0] as string;
  expect((await send(engine, "OpenLot", room.organizerId, { lotId }, true)).accepted).toBe(true);
  const amount = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid;
  expect(
    (
      await send(engine, "PlaceBid", owner, {
        lotId,
        paddleId: room.paddleOf.get(owner),
        amountRaw: amount,
      })
    ).accepted,
  ).toBe(true);
  return engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.endsAtMs ?? 0;
}

async function runPast(engine: AuctionEngine, endsAtMs: number): Promise<void> {
  await sleep(Math.max(0, endsAtMs - Date.now()) + 250);
  engine.tick();
  await engine.settle(room.auctionId);
}

async function statusOf(lotIndex: number): Promise<string | undefined> {
  const [row] = await db
    .select({ status: lots.status })
    .from(lots)
    .where(eq(lots.id, room.lotIds[lotIndex] as string));
  return row?.status;
}

const outagePauses = async (): Promise<number> =>
  (await loadEvents(db, room.auctionId)).filter(
    (event) => event.type === "AuctionPaused" && event.actor === ENGINE_ACTOR,
  ).length;

describe("OUTAGE PAUSE — grace and ownership", () => {
  it("back 300 ms before the deadline: still an outage, the auction pauses", async () => {
    const ends = await openWithBid(first, 0);
    await first.settle(room.auctionId);
    // Down for all but the last 300 ms of the lot.
    await sleep(Math.max(0, ends - Date.now() - 300));
    const second = newEngine();
    await second.ensureAuction(room.auctionId);
    await runPast(second, ends);
    expect(await statusOf(0), "sold to the pre-outage leader").toBe("on_block");
    expect(second.snapshotOf(room.auctionId)?.snapshot?.auctionStatus).toBe("paused");
    expect(await outagePauses()).toBe(1);

    // Resumed with a fresh clock, it is an ordinary running lot and closes.
    expect((await send(second, "ResumeAuction", room.organizerId, {}, true)).accepted).toBe(true);
    await runPast(second, second.snapshotOf(room.auctionId)?.snapshot?.currentLot?.endsAtMs ?? 0);
    expect(await statusOf(0)).toBe("sold");

    // A lot THIS engine opens, inside the grace of its load, is never paused.
    const own = await openWithBid(second, 1);
    await runPast(second, own);
    expect(await statusOf(1)).toBe("sold");
    expect(await outagePauses()).toBe(1);
  }, 40_000);

  it("a lazy load long after boot (rehydration failed) is covered too", async () => {
    const booted = newEngine(); // boots now, but does not load the auction
    const old = newEngine();
    const ends = await openWithBid(old, 2);
    await old.settle(room.auctionId); // the old engine dies here
    await sleep(Math.max(0, ends - Date.now()) + 300);
    // The deadline is AFTER `booted` started: only its load time tells.
    await booted.ensureAuction(room.auctionId);
    booted.tick();
    await booted.settle(room.auctionId);
    expect(await statusOf(2)).toBe("on_block");
    expect(booted.snapshotOf(room.auctionId)?.snapshot?.auctionStatus).toBe("paused");
    expect(await outagePauses()).toBe(2);
  }, 20_000);
});
