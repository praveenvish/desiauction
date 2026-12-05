// DROPPED DATABASE CONNECTIONS (audit 2026-12 ARCH-03, ARCH-04).
//
// ARCH-03: postgres.js 3.4.9 could throw from a `setImmediate` after its socket
// closed (`nextWrite`, connection.js:255) — an error nobody can catch, which
// the engine's fatal-on-uncaught policy turns into a dead process and a room
// on "Reconnecting". patches/postgres@3.4.9.patch fails the queries instead.
// The drill below cuts the engine pool's connections from outside while bids
// flow, several times; an uncaught throw fails the run (vitest reports it).
//
// ARCH-04: a command whose write committed before the failure was answered
// `command_failed`. The engine now looks at what the command wrote and answers
// with that. Both are asserted against the event log.
import { loadEvents } from "@desiauction/auction";
import { DEFAULT_AUCTION_CONFIG, type AuctionConfig, type CommandAck } from "@desiauction/core";
import * as schema from "@desiauction/db";
import { newId, type Db } from "@desiauction/db";
import { drizzle } from "drizzle-orm/postgres-js";
import { pino } from "pino";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, sql } from "../db.js";
import { AuctionEngine } from "../engine-core.js";
import { env } from "../env.js";
import { seedRoom, teardownRoom, type Room } from "./room-fixture.js";

// eslint-disable-next-line no-restricted-syntax -- a test knob, not app configuration: BLIP_LOG shows the engine's log
const logger = pino({ level: process.env["BLIP_LOG"] ?? "silent" });
const CONFIG: AuctionConfig = {
  ...DEFAULT_AUCTION_CONFIG,
  squadMin: 1,
  timer: { initialSeconds: 600, extensionSeconds: 15 },
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The drill's engine gets its OWN pool, named, so the cut below reaches only
// these connections and never another suite running beside this one.
const APP = `engine-blip-${newId().slice(-8).toLowerCase()}`;
const drillSql = postgres(env.DATABASE_URL, { max: 4, connection: { application_name: APP } });
const drillDb = drizzle(drillSql, { schema }) as unknown as Db;

let failNextSnapshots = 0;
const engine = new AuctionEngine({
  db: drillDb,
  logger,
  onSnapshot: () => {
    if (failNextSnapshots > 0) {
      failNextSnapshots -= 1;
      throw new Error("injected failure after the write committed");
    }
  },
});

let room: Room;
beforeAll(async () => {
  room = await seedRoom(engine, CONFIG, { teams: 4, players: 3, label: "Blip" });
});

afterAll(async () => {
  await teardownRoom(room);
  await drillSql.end({ timeout: 2 });
  await sql.end();
});

function bid(lotId: string, owner: string, amountRaw: number): Promise<CommandAck> {
  return engine.submit({
    commandId: newId(),
    auctionId: room.auctionId,
    type: "PlaceBid",
    actor: owner,
    conduct: false,
    payload: { lotId, paddleId: room.paddleOf.get(owner), amountRaw },
  });
}

async function acceptedInLog(lotId: string): Promise<number> {
  return (await loadEvents(db, room.auctionId)).filter(
    (event) => event.type === "BidAccepted" && event.payload["lotId"] === lotId,
  ).length;
}

describe("DROPPED CONNECTIONS — one command fails, the engine does not", () => {
  it("ARCH-04: a bid that committed before the failure is answered accepted, never failed", async () => {
    const lotId = room.lotIds[0] as string;
    const conducted = await engine.submit({
      commandId: newId(),
      auctionId: room.auctionId,
      type: "OpenLot",
      actor: room.organizerId,
      conduct: true,
      payload: { lotId },
    });
    expect(conducted.accepted).toBe(true);
    const [first, second] = room.ownerIds as [string, string];
    const minimum = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;

    // The write commits, then the rebuild after it throws once.
    failNextSnapshots = 1;
    const ack = await bid(lotId, first, minimum);
    expect(ack).toMatchObject({ accepted: true, amount: minimum });
    expect(await acceptedInLog(lotId)).toBe(1);

    // Twice: the catch-up rebuild fails as well. Still the truth, and the next
    // command catches the engine up before it runs.
    const next = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;
    failNextSnapshots = 2;
    expect(await bid(lotId, second, next)).toMatchObject({ accepted: true, amount: next });
    const refused = await bid(lotId, first, next);
    expect(refused).toMatchObject({ accepted: false, reason: "BELOW_CURRENT" });
    expect(engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.currentBid?.amount).toBe(next);

    // A refusal that was recorded is answered as that refusal.
    failNextSnapshots = 1;
    expect(await bid(lotId, first, next)).toMatchObject({
      accepted: false,
      reason: "BELOW_CURRENT",
    });
    expect(await acceptedInLog(lotId)).toBe(2);
  });

  it("ARCH-03: pool connections cut under bidding cost a command, never the process", async () => {
    const lotId = room.lotIds[0] as string;
    const acks: CommandAck[] = [];
    const drill = { stop: false };
    const bidding = (async () => {
      for (let i = 0; !drill.stop && i < 400; i++) {
        const owner = room.ownerIds[i % room.ownerIds.length] as string;
        const amount = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;
        acks.push(await bid(lotId, owner, amount));
      }
    })();
    let cut = 0;
    for (let round = 0; round < 4; round++) {
      await sleep(250);
      const rows = await sql<{ n: number }[]>`
        select count(pg_terminate_backend(pid))::int as n from pg_stat_activity
        where application_name = ${APP} and pid <> pg_backend_pid()`;
      cut += rows[0]?.n ?? 0;
    }
    await sleep(300);
    drill.stop = true;
    await bidding;
    await engine.settle(room.auctionId);

    expect(cut, "the drill never cut a connection").toBeGreaterThan(0);
    // The engine still serves: once the pool has reconnected, bids land again.
    let last: CommandAck | undefined;
    for (let attempt = 0; attempt < 5 && last?.accepted !== true; attempt++) {
      await sleep(attempt * 200);
      const owner = room.ownerIds[attempt % room.ownerIds.length] as string;
      const amount = engine.snapshotOf(room.auctionId)?.snapshot?.currentLot?.nextMinimumBid ?? 0;
      last = await bid(lotId, owner, amount);
      acks.push(last);
    }
    expect(last?.accepted, `the engine stopped serving: ${String(last?.reason)}`).toBe(true);
    // No bid in the ledger was answered as anything but accepted (ARCH-04).
    const accepted = acks.filter((ack) => ack.accepted).length;
    const failed = acks.filter((ack) => ack.reason === "command_failed").length;
    expect(await acceptedInLog(lotId)).toBe(accepted + 2); // + the two from the test above
    expect(engine.snapshotOf(room.auctionId)?.halted).toBeNull();
    // eslint-disable-next-line no-console
    console.log(
      `blip drill: ${String(cut)} connections cut · ${String(acks.length)} bids · ${String(failed)} command_failed`,
    );
  }, 40_000);
});
