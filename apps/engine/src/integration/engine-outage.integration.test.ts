// RECOVERY CERTIFICATION — the engine comes back AFTER a lot's deadline
// (audit 2026-12 ARCH-02 / ARCH-S1, founder decision D1).
//
// The other recovery drills restart the engine while the clock is still
// running. This one keeps it down past the deadline. The old engine sold the
// player the instant it came back, to whoever led before the crash; the rule
// now is: pause, wait for the auctioneer, and give the lot a fresh clock on
// Resume. A deadline that passes while the engine IS running still closes the
// lot exactly as before, and the control half of this drill proves that too.
//
// Real time, short clocks: the aggregate stamps deadlines with the wall clock,
// so a fake engine clock cannot express "booted after the deadline" honestly.
import { buildLiveSnapshot, loadEvents, type AuctionRecord } from "@desiauction/auction";
import { DEFAULT_AUCTION_CONFIG, replayAuction, type AuctionConfig } from "@desiauction/core";
import { auctions, lots, newId, registrations } from "@desiauction/db";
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
  timer: { initialSeconds: 3, extensionSeconds: 1 },
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let room: Room;
const before = new AuctionEngine({ db, logger, onSnapshot: () => undefined });

beforeAll(async () => {
  room = await seedRoom(before, CONFIG, { teams: 2, players: 3, label: "Outage" });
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

describe("RECOVERY CERTIFICATION — engine down past the deadline (ARCH-S1)", () => {
  it("pauses instead of selling, gives a fresh clock on Resume, and still sells normally after", async () => {
    const lotId = room.lotIds[0] as string;
    const [first, second] = room.ownerIds as [string, string];
    expect((await send(before, "OpenLot", room.organizerId, { lotId }, true)).accepted).toBe(true);
    const bid = before.snapshotOf(room.auctionId)?.snapshot?.currentLot;
    expect(
      (
        await send(before, "PlaceBid", first, {
          lotId,
          paddleId: room.paddleOf.get(first),
          amountRaw: bid?.nextMinimumBid,
        })
      ).accepted,
    ).toBe(true);
    const missed = before.snapshotOf(room.auctionId)?.snapshot?.currentLot?.endsAtMs ?? 0;

    // THE ENGINE DIES and stays down until the deadline has passed.
    await before.settle(room.auctionId);
    await sleep(Math.max(0, missed - Date.now()) + 300);
    expect(Date.now()).toBeGreaterThan(missed);

    const after = new AuctionEngine({ db, logger, onSnapshot: () => undefined });
    // ensureAuction, not rehydrate(): rehydrate loads EVERY live auction in
    // the database, and other suites run beside this one.
    await after.ensureAuction(room.auctionId);
    after.tick();
    await after.settle(room.auctionId);
    after.tick(); // a second tick must not pause twice
    await after.settle(room.auctionId);

    const [lot] = await db
      .select({ status: lots.status, soldPrice: lots.soldPrice, held: lots.heldRemainingMs })
      .from(lots)
      .where(eq(lots.id, lotId));
    expect(lot?.status, "the lot was hammered while nobody could bid").toBe("on_block");
    expect(lot?.soldPrice).toBeNull();
    expect(lot?.held, "Resume must restore a fresh opening window").toBe(3_000);
    const [reg] = await db
      .select({ teamId: registrations.teamId })
      .from(registrations)
      .where(eq(registrations.id, room.regIds[0] as string));
    expect(reg?.teamId).toBeNull();
    expect(after.snapshotOf(room.auctionId)?.snapshot?.auctionStatus).toBe("paused");

    // The pause is an EVENT, by the engine, saying why — so replay reproduces it.
    const events = await loadEvents(db, room.auctionId);
    const paused = events.filter((event) => event.type === "AuctionPaused");
    expect(paused).toHaveLength(1);
    expect(paused[0]?.actor).toBe(ENGINE_ACTOR);
    expect(paused[0]?.payload).toMatchObject({ cause: "engine_outage", missedEndsAtMs: missed });
    expect(events.at(-1)).toMatchObject({
      type: "TimerHeld",
      payload: { lotId, heldRemainingMs: 3_000 },
    });
    expect(events.some((event) => event.type === "LotSold")).toBe(false);

    // Nobody bids into a paused room.
    expect(
      await send(after, "PlaceBid", second, {
        lotId,
        paddleId: room.paddleOf.get(second),
        amountRaw: 10_000_000,
      }),
    ).toMatchObject({ accepted: false });

    // The auctioneer resumes: a fresh clock, and the owner shut out by the
    // outage gets their bid in.
    const resumedAt = Date.now();
    expect((await send(after, "ResumeAuction", room.organizerId, {}, true)).accepted).toBe(true);
    const fresh = after.snapshotOf(room.auctionId)?.snapshot?.currentLot;
    expect(fresh?.lotId).toBe(lotId);
    expect(fresh?.endsAtMs ?? 0).toBeGreaterThanOrEqual(resumedAt + 3_000);
    const outbid = await send(after, "PlaceBid", second, {
      lotId,
      paddleId: room.paddleOf.get(second),
      amountRaw: fresh?.nextMinimumBid,
    });
    expect(outbid.accepted).toBe(true);

    // CONTROL: this deadline passes while the engine is running, so the timer
    // sells as it always has.
    const ends = after.snapshotOf(room.auctionId)?.snapshot?.currentLot?.endsAtMs ?? 0;
    await sleep(Math.max(0, ends - Date.now()) + 300);
    after.tick();
    await after.settle(room.auctionId);
    const [sold] = await db
      .select({ status: lots.status, paddle: lots.soldToPaddleId })
      .from(lots)
      .where(eq(lots.id, lotId));
    expect(sold).toEqual({ status: "sold", paddle: room.paddleOf.get(second) });
    expect(after.snapshotOf(room.auctionId)?.snapshot?.auctionStatus).toBe("live");

    // Deterministic: the log folds, and a cold engine rebuilds the same bytes.
    expect(replayAuction(await loadEvents(db, room.auctionId)).ok).toBe(true);
    const [row] = await db
      .select({ status: auctions.status })
      .from(auctions)
      .where(eq(auctions.id, room.auctionId));
    const record = after.snapshotOf(room.auctionId)?.record as AuctionRecord;
    const rebuilt = await buildLiveSnapshot(db, { ...record, status: row?.status ?? "live" });
    expect(rebuilt.ok && rebuilt.serialized).toBe(after.snapshotOf(room.auctionId)?.serialized);
  }, 20_000);

  it("a manual pause is untouched: no outage pause for an auction already paused at boot", async () => {
    const lotId = room.lotIds[1] as string;
    const engine = new AuctionEngine({ db, logger, onSnapshot: () => undefined });
    expect((await send(engine, "OpenLot", room.organizerId, { lotId }, true)).accepted).toBe(true);
    expect((await send(engine, "PauseAuction", room.organizerId, {}, true)).accepted).toBe(true);
    await sleep(3_300);
    const restarted = new AuctionEngine({ db, logger, onSnapshot: () => undefined });
    await restarted.ensureAuction(room.auctionId);
    restarted.tick();
    await restarted.settle(room.auctionId);
    const events = await loadEvents(db, room.auctionId);
    expect(
      events.filter((event) => event.actor === ENGINE_ACTOR && event.type === "AuctionPaused"),
    ).toHaveLength(1); // still only the first drill's
    expect(events.at(-1)?.type).toBe("TimerHeld");
  }, 15_000);
});
