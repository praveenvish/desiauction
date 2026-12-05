// THE postgres.js PATCH, CASE BY CASE (audit 2026-12 ARCH-03).
//
// patches/postgres@3.4.9.patch carries four fixes for a connection whose
// backend dies (all fixed upstream only in the v4 rewrite). Each case below
// fails on unpatched 3.4.9: the first by committing half a transaction, the
// second by a statement that never settles, the third by answering the next
// session's first query with the dead session's error. (The `nextWrite` crash
// itself is timing-bound; db-blip.integration.test.ts drills it.) One
// connection per pool makes each case deterministic.
import { newId } from "@desiauction/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { env } from "../env.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const TABLE = `pg_patch_probe_${newId().slice(-8).toLowerCase()}`;
const admin = postgres(env.DATABASE_URL, { max: 1, onnotice: () => undefined });
const pools: postgres.Sql[] = [];

function pool(options: postgres.Options<Record<string, never>> = {}): postgres.Sql {
  const created = postgres(env.DATABASE_URL, { max: 1, ...options });
  pools.push(created);
  return created;
}

async function kill(pid: number): Promise<void> {
  await admin`select pg_terminate_backend(${pid})`;
}

beforeAll(async () => {
  await admin.unsafe(`create table ${TABLE} (id int primary key)`);
});

afterAll(async () => {
  await admin.unsafe(`drop table if exists ${TABLE}`);
  for (const each of pools) {
    await each.end({ timeout: 1 });
  }
  await admin.end({ timeout: 1 });
});

describe("postgres.js 3.4.9, patched: a dead backend fails statements, never more", () => {
  it("a transaction that lost its connection commits nothing of what follows (upstream #1248)", async () => {
    const sql = pool();
    const outcome = await sql
      .begin(async (tx) => {
        const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        const queued = sql`select 1`; // waits for the only connection
        await kill(row?.pid ?? 0);
        await queued.catch(() => undefined); // the pool reconnects the same connection
        await tx.unsafe(`insert into ${TABLE} values (1)`); // unpatched: autocommits
      })
      .then(
        () => "committed",
        (error: unknown) => (error as { code?: string }).code,
      );
    expect(outcome).toBe("CONNECTION_CLOSED");
    await sleep(200);
    expect(await admin.unsafe(`select id from ${TABLE}`)).toHaveLength(0);
  });

  it("a statement after the close is refused, not left hanging or crashing (upstream #1208, #1248)", async () => {
    const sql = pool();
    let second = "pending";
    let finished: () => void = () => undefined;
    const callbackDone = new Promise<void>((resolve) => (finished = resolve));
    const outcome = await sql
      .begin(async (tx) => {
        try {
          const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
          await kill(row?.pid ?? 0);
          await sleep(300); // the close is processed; nothing else is queued
          // Unpatched, this statement never settles (or, on a reserved
          // connection, throws from nextWrite outside any promise).
          await tx`select 2`;
          second = "ran";
        } catch (error) {
          second = (error as { code?: string }).code ?? "error";
        } finally {
          finished();
        }
      })
      .then(
        () => "committed",
        (error: unknown) => (error as { code?: string }).code,
      );
    expect(outcome).toBe("CONNECTION_CLOSED");
    await Promise.race([callbackDone, sleep(2_000)]);
    expect(second).toBe("CONNECTION_CLOSED");
    // And the pool serves the next caller.
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
  });

  it("the first query after a backend died mid-query is answered by the new session (upstream #1226, #1250)", async () => {
    const sql = pool({ connect_timeout: 3 });
    const [row] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
    const inFlight = sql`select pg_sleep(1)`.catch(
      (error: unknown) => (error as { code?: string }).code,
    );
    await sleep(100);
    await kill(row?.pid ?? 0);
    await inFlight;
    const started = Date.now();
    // Unpatched: rejects with the dead session's FATAL (57P01).
    expect(await sql`select 1 as one`).toEqual([{ one: 1 }]);
    expect(Date.now() - started, "the reconnect waited for CONNECT_TIMEOUT").toBeLessThan(2_000);
  });
});
