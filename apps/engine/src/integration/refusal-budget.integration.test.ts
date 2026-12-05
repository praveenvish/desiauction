// REFUSED BIDS DO NOT GROW THE LEDGER WITHOUT END (audit 2026-12 ARCH-07).
//
// One owner repeating a bid below the current price wrote a BidRejected event
// per attempt, 6,000 in five minutes, all inside the general meter. Past a
// per-actor budget a refusal is now answered but not written; an accepted bid
// is never touched by it.
import { loadEvents } from "@desiauction/auction";
import { DEFAULT_AUCTION_CONFIG, type AuctionConfig } from "@desiauction/core";
import { newId } from "@desiauction/db";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, sql } from "../db.js";
import { AuctionEngine } from "../engine-core.js";
import { seedRoom, teardownRoom, type Room } from "./room-fixture.js";

const CONFIG: AuctionConfig = {
  ...DEFAULT_AUCTION_CONFIG,
  squadMin: 1,
  timer: { initialSeconds: 600, extensionSeconds: 15 },
};
// The engine's clock stands still unless the test moves it, so the budget's
// refill is exact.
let clock = Date.now();
// The engine's log lines, kept so the test can read the unrecorded refusals.
const logged: Record<string, unknown>[] = [];
const engine = new AuctionEngine({
  db,
  logger: pino(
    { level: "warn" },
    {
      write: (line: string) => {
        logged.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  ),
  onSnapshot: () => undefined,
  nowMs: () => clock,
});
let room: Room;

beforeAll(async () => {
  room = await seedRoom(engine, CONFIG, { teams: 2, players: 2, label: "Refusals" });
});

afterAll(async () => {
  await teardownRoom(room);
  await sql.end();
});

function bid(owner: string, amountRaw: number) {
  return engine.submit({
    commandId: newId(),
    auctionId: room.auctionId,
    type: "PlaceBid",
    actor: owner,
    conduct: false,
    payload: { lotId: room.lotIds[0], paddleId: room.paddleOf.get(owner), amountRaw },
  });
}

async function refusalsBy(actor: string): Promise<number> {
  return (await loadEvents(db, room.auctionId)).filter(
    (event) => event.type === "BidRejected" && event.actor === actor,
  ).length;
}

describe("REFUSAL BUDGET (ARCH-07)", () => {
  it("answers every refusal, writes at most the budget, and never holds back an accepted bid", async () => {
    const [leader, noisy] = room.ownerIds as [string, string];
    const opened = await engine.submit({
      commandId: newId(),
      auctionId: room.auctionId,
      type: "OpenLot",
      actor: room.organizerId,
      conduct: true,
      payload: { lotId: room.lotIds[0] },
    });
    expect(opened.accepted).toBe(true);
    const first = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;
    expect((await bid(leader, first)).accepted).toBe(true);

    // 45 refused bids in one instant: every one answered with its reason...
    for (let i = 0; i < 45; i++) {
      expect(await bid(noisy, first)).toMatchObject({ accepted: false, reason: "BELOW_CURRENT" });
    }
    // ...but only the budget (30) is in the ledger.
    expect(await refusalsBy(noisy)).toBe(30);
    // The other 15 leave a structured log line each, ids only (audit 2026-12 review).
    const unrecorded = logged.filter(
      (line) => line["msg"] === "bid refusal not recorded (refusal budget spent)",
    );
    expect(unrecorded).toHaveLength(15);
    expect(unrecorded[0]).toMatchObject({
      auctionId: room.auctionId,
      actor: noisy,
      lotId: room.lotIds[0],
      amount: first,
      code: "BELOW_CURRENT",
      receivedAtMs: clock, // stamped on arrival by the engine's clock
    });
    // Another bidder's refusals are their own budget.
    expect(await bid(leader, first)).toMatchObject({ accepted: false, reason: "ALREADY_LEADING" });
    expect(await refusalsBy(leader)).toBe(1);

    // The spent budget never holds back a bid that is good.
    const next = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;
    expect(await bid(noisy, next)).toMatchObject({ accepted: true, amount: next });

    // It refills at one a second.
    clock += 5_000;
    for (let i = 0; i < 8; i++) {
      await bid(noisy, first);
    }
    expect(await refusalsBy(noisy)).toBe(35);
  }, 30_000); // about 60 commands, one at a time, beside the other suites
});
