// THE SINGLE-WRITER LEASE AFTER ITS SESSION DIES (audit 2026-12 review).
//
// When the reserved connection's backend died, postgres.js reconnected it and
// verify() took the lock afresh on the new session, then "gave back the extra
// nesting level" it assumed it had taken. That released the lock entirely,
// verify() still said true, and a second engine could start. Now the lease
// remembers its session (pg_backend_pid) and keeps a lock it had to retake.
import { newId } from "@desiauction/db";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { env } from "../env.js";
import {
  acquireSingleWriterLease,
  SINGLE_WRITER_LOCK_CLASS,
  SINGLE_WRITER_LOCK_KEY,
} from "../single-writer.js";

const APP = `lease-${newId().slice(-8).toLowerCase()}`;
const admin = postgres(env.DATABASE_URL, { max: 1, onnotice: () => undefined });
const pool = postgres(env.DATABASE_URL, { max: 2, connection: { application_name: APP } });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterAll(async () => {
  await pool.end({ timeout: 2 });
  await admin.end({ timeout: 2 });
});

async function holders(): Promise<string[]> {
  const rows = await admin<{ app: string }[]>`
    select a.application_name as app from pg_locks l join pg_stat_activity a using (pid)
    where l.locktype = 'advisory' and l.classid = ${SINGLE_WRITER_LOCK_CLASS}::oid
      and l.objid = ${SINGLE_WRITER_LOCK_KEY}::oid and l.granted
      and l.database = (select oid from pg_database where datname = current_database())`;
  return rows.map((row) => row.app);
}

describe("SINGLE-WRITER LEASE — a reconnected session", () => {
  it("verify() says true only while the lock is really held, and keeps a retaken lock", async () => {
    const lease = await acquireSingleWriterLease(pool);
    expect(await lease.verify()).toBe(true);
    expect(await holders()).toEqual([APP]);

    await admin`select pg_terminate_backend(pid) from pg_stat_activity where application_name = ${APP}`;
    await sleep(300);
    expect(await holders()).toEqual([]); // the lock died with the session
    // Ordinary pool traffic after the drop, as the engine has (bids, ticks):
    // it reconnects the reserved connection's slot underneath the lease.
    await Promise.allSettled([pool`select 1`, pool`select 2`, pool`select pg_sleep(0.05)`]);

    // The next verify retakes the lock on the new session and must KEEP it.
    const retaken = await lease.verify();
    expect(retaken).toBe(true);
    expect(await holders(), "verify said true with nobody holding the lock").toEqual([APP]);
    // And the next one, on the same session again, stays at exactly one level.
    expect(await lease.verify()).toBe(true);
    expect(await holders()).toEqual([APP]);
    await lease.release();
    expect(await holders()).toEqual([]);
  });
});
