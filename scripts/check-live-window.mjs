#!/usr/bin/env node
// THE LIVE-WINDOW FREEZE (Canon C-22).
//
// "No production deploy, migration, or risky maintenance while any auction is
// LIVE; the platform knows its own live windows and enforces the freeze."
//
// It knew its own live windows and enforced nothing (audit PA-1 §19): both
// deploy workflows went straight to `flyctl deploy`, and a deploy restarts the
// engine. The engine is the single writer and holds every lot timer in memory,
// so a restart mid-auction stops the countdown on every screen in the room —
// and until PA-1R Phase 1.4 it did not resume until somebody touched the
// auction, which during a lot nobody does.
//
// This is the enforcement. Two questions, no dependencies beyond psql:
//
//   1. Is an auction live or paused RIGHT NOW?
//   2. Is one ABOUT to be? (PRR 2026-09-29.) The first question alone let a
//      deploy dispatched at 19:50 through for an auction announced for 20:00:
//      nothing was live when it asked, the organizer pressed Start while the
//      images were pulling, and the engine was swapped under the first lot.
//      Seasons carry the announced start (`competitions.auction_starts_at`,
//      0095), so the freeze now opens LEAD minutes before it and stays open
//      LATE minutes after it for a night that is running behind — for as long
//      as the auction exists and has not started. Once it starts, question 1
//      holds it. A season with a date and no auction yet does not count.
//      A real auction that is scheduled on a season with NO announced start
//      also refuses (audit 2026-12, OPS-06): with no time there is no lead to
//      give, so it could start at any moment. Only one created or touched in
//      the last RECENT days, so a forgotten auction cannot hold every deploy
//      for ever, and it has its own narrow override.
//
//   node scripts/check-live-window.mjs          # refuse inside a live window
//   node scripts/check-live-window.mjs --warn   # report, exit 0 (staging)
//
// Env:
//   DATABASE_URL   the environment being deployed to.
//   DEPLOY_ANYWAY  set to "1" to override — an operator MUST type this, and it
//                  is echoed loudly, because there are real reasons to deploy
//                  during a live window and "the engine is already broken" is
//                  the main one. Waives every refusal below.
//   DEPLOY_DESPITE_UNANNOUNCED  set to "1" to waive ONLY the "scheduled with
//                  no start time" refusal — for an auction the founder has
//                  checked is not about to start. It never waives a live,
//                  paused or announced-and-imminent auction.
//   LIVE_WINDOW_UNANNOUNCED_DAYS  how recently an unannounced auction must have
//                  been created or changed to count (default 7).
//   LIVE_WINDOW_LEAD_MINUTES  how long before an announced start the freeze
//                  opens (default 120).
//   LIVE_WINDOW_LATE_MINUTES  how long after it the freeze holds while the
//                  auction still has not started (default 180).
//
// Exit 0 = clear to deploy. Exit 1 = a live window. Exit 2 = could not tell,
// which is also a refusal: an unreachable database is not evidence of safety.

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const DEFAULT_LEAD_MINUTES = 120;
export const DEFAULT_LATE_MINUTES = 180;
export const DEFAULT_UNANNOUNCED_DAYS = 7;

/**
 * A PRACTICE AUCTION (0101) NEVER HOLDS A DEPLOY. It is a rehearsal the engine
 * rehydrates like any room after a restart, and one an organiser forgot to end
 * would otherwise freeze every deploy until someone found it. Read through
 * `to_jsonb` so the check also runs on a database that has not yet applied
 * 0101 — it runs BEFORE the migrations it guards.
 */
const REAL_ONLY = `coalesce(to_jsonb(a) ->> 'kind', 'real') = 'real'`;

/**
 * `paused` counts as live, and that is the point rather than an edge case.
 *
 * A paused auction is a room of people waiting — a dispute being settled, a
 * phone call — with a lot still on the block and its remaining time banked in
 * `held_remaining_ms`. Restarting into that is worse than restarting into an
 * active lot, because nobody is watching a clock that would show them the
 * problem.
 */
export const LIVE_QUERY = `
  select a.name, a.status, c.name as competition
    from auctions a
    join competitions c on c.id = a.competition_id
   where a.status in ('live', 'paused')
     and ${REAL_ONLY}
   order by a.name
`;

/**
 * A season whose auction is announced inside the window, EXISTS, and has not
 * started.
 *
 * The auction has to exist — a row in `scheduled` — because anybody who runs a
 * club can type a start time into a season, and a date on a season that never
 * got as far as creating its auction is a plan, not a night. Counting those
 * let one abandoned test season hold every production deploy for five hours,
 * an urgent fix included (caught in review). An auction that has been created
 * is an organizer who is setting the room up.
 *
 * One that has started is question one's. One that is completed or abandoned
 * is over, however recently. The minutes arrive as psql variables, never
 * spliced into the text.
 */
export const IMMINENT_QUERY = `
  select c.name,
         to_char(c.auction_starts_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') as starts_ist
    from competitions c
    join auctions a on a.competition_id = c.id and a.status = 'scheduled' and ${REAL_ONLY}
   where c.auction_starts_at is not null
     and c.auction_starts_at >= now() - make_interval(mins => :late)
     and c.auction_starts_at <= now() + make_interval(mins => :lead)
   order by c.auction_starts_at
`;

/**
 * A real auction that EXISTS, has not started, and whose season has NO
 * announced start (audit 2026-12, OPS-06).
 *
 * The announced start is optional, so the question above cannot see such a
 * night at all: it said "clear to deploy" at 19:55 for an auction the
 * organiser was about to start at 20:00 with no time typed in. With no time to
 * measure a lead from, the only honest answer is that it could start at any
 * moment.
 *
 * ONLY A RECENT ONE (review of OPS-06). Any organiser can create an auction
 * and never run it; counting every such row would let one forgotten auction
 * hold every production deploy for ever. So it counts only when the auction
 * was created, or its log last moved, within the past :days days — auctions
 * have `created_at` and no updated column, so "last changed" is the newest
 * `auction_events.created_at` (the engine writes one for every change, queued
 * lots included). The way out is to set the season's auction start time (then
 * the window above applies), to abort an auction that is not going to happen,
 * or DEPLOY_DESPITE_UNANNOUNCED=1, which waives this refusal and nothing else.
 */
export const UNANNOUNCED_QUERY = `
  select c.name, a.name,
         to_char(greatest(a.created_at, max(e.created_at)) at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') as touched_ist
    from competitions c
    join auctions a on a.competition_id = c.id and a.status = 'scheduled' and ${REAL_ONLY}
    left join auction_events e on e.auction_id = a.id
   where c.auction_starts_at is null
   group by c.id, c.name, a.id, a.name, a.created_at
  having greatest(a.created_at, max(e.created_at)) >= now() - make_interval(days => :days)
   order by c.name, a.name
`;

/**
 * The connection, as libpq environment variables.
 *
 * THE URL USED TO BE AN ARGUMENT TO psql (PRR 2026-09-29). Node puts the whole
 * command line into the message of the error it throws when a child exits
 * non-zero — "Command failed: psql postgres://owner:PASSWORD@host/db ..." — and
 * this script printed that message. So any failure other than the one it
 * recognised wrote the database OWNER's password into the deploy log, which is
 * kept by GitHub and shipped to the log store. It is also visible in the
 * process list for as long as psql runs.
 *
 * In the environment it is in neither place. Every part is decoded, because a
 * URL carries them percent-encoded and libpq reads these variables literally.
 */
export function connectionEnv(databaseUrl) {
  const url = new URL(databaseUrl);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL is not a postgres URL");
  }
  const env = {
    PGHOST: decodeURIComponent(url.hostname),
    PGPORT: url.port === "" ? "5432" : url.port,
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, "")),
    PGCONNECT_TIMEOUT: "10",
    PGAPPNAME: "check-live-window",
  };
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode !== null && sslmode !== "") {
    env.PGSSLMODE = sslmode;
  }
  return env;
}

/**
 * What may be printed about a failure: psql's own words, and never ours.
 *
 * psql's stderr names the host and the reason and does not echo credentials,
 * but a connection URL can still reach it through a server message, so anything
 * URL-shaped loses its userinfo and the password is removed wherever it occurs,
 * in both the form it is typed and the form a URL carries it.
 */
export function printableFailure(error, password = "") {
  const stderr = typeof error?.stderr === "string" ? error.stderr : "";
  const text = stderr.trim() !== "" ? stderr.trim() : "psql exited without saying why";
  let printable = text.replace(/\b(postgres(?:ql)?:\/\/)[^@\s/]*@/gi, "$1***@");
  if (password !== "") {
    for (const form of new Set([password, encodeURIComponent(password)])) {
      printable = printable.split(form).join("***");
    }
  }
  return printable;
}

/** Days from the environment; anything that is not a sane number is the default. */
export function daysFrom(raw, fallback) {
  if (typeof raw !== "string" || !/^\d{1,3}$/.test(raw)) {
    return fallback;
  }
  const value = Number(raw);
  return value >= 1 && value <= 365 ? value : fallback;
}

/**
 * The verdict, from the three answers and the two overrides. Pure, so the
 * rule that matters most is pinned by a test without a database: the narrow
 * override can never let a deploy into a live, paused or imminent auction.
 * Returns "clear", "override" (DEPLOY_ANYWAY), "waived" (only unannounced
 * auctions, DEPLOY_DESPITE_UNANNOUNCED) or "refuse".
 */
export function verdict({ live, imminent, unannounced, anyway, despiteUnannounced }) {
  if (live.length === 0 && imminent.length === 0 && unannounced.length === 0) return "clear";
  if (anyway) return "override";
  if (live.length === 0 && imminent.length === 0 && despiteUnannounced) return "waived";
  return "refuse";
}

/** Minutes from the environment; anything that is not a sane number is the default. */
export function minutesFrom(raw, fallback) {
  if (typeof raw !== "string" || !/^\d{1,4}$/.test(raw)) {
    return fallback;
  }
  const value = Number(raw);
  return value <= 24 * 60 ? value : fallback;
}

const FIELD = "\u001f";

function ask(env, query, variables = {}) {
  const args = ["-X", "-q", "-t", "-A", "-F", FIELD, "-v", "ON_ERROR_STOP=1"];
  for (const [name, value] of Object.entries(variables)) {
    args.push("-v", `${name}=${String(value)}`);
  }
  // Over stdin: `-c` does not interpolate psql variables, a script does.
  const out = execFileSync("psql", args, {
    encoding: "utf8",
    input: query,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env, DATABASE_URL: "" },
  });
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => line.split(FIELD));
}

function main() {
  const url = process.env["DATABASE_URL"];
  const warnOnly = process.argv.includes("--warn");
  const override = process.env["DEPLOY_ANYWAY"] === "1";
  const despiteUnannounced = process.env["DEPLOY_DESPITE_UNANNOUNCED"] === "1";

  if (url === undefined || url === "") {
    console.error("check-live-window needs DATABASE_URL");
    process.exit(warnOnly ? 0 : 2);
  }

  let env;
  try {
    env = connectionEnv(url);
  } catch {
    // Not the URL itself, and not the parser's message, which quotes it.
    console.error("check-live-window: DATABASE_URL could not be read as a postgres URL");
    process.exit(warnOnly ? 0 : 2);
  }

  const couldNotTell = (error) => {
    // Could not ask. That is not a "no".
    console.error(
      "\nCould not determine whether an auction is live:\n" +
        `  ${printableFailure(error, env.PGPASSWORD)}\n\n` +
        "Refusing rather than assuming. An unreachable database is not evidence\n" +
        "that the room is empty.\n",
    );
    process.exit(warnOnly ? 0 : 2);
  };

  let live;
  try {
    live = ask(env, LIVE_QUERY);
  } catch (error) {
    // A FRESH DATABASE IS THE ONE ERROR THAT IS AN ANSWER. Before the first
    // migration there is no `auctions` table, so no auction can be live — and the
    // freeze now runs on the host BEFORE migrate (deploy-host.yml), so the first
    // deploy onto an empty database would otherwise be refused forever, and
    // `DEPLOY_ANYWAY` cannot help: an unanswerable question is never overridden.
    // Only this exact error qualifies; anything else is still "could not tell".
    const stderr = String(error?.stderr ?? "");
    if (/relation "(?:public\.)?auctions" does not exist/.test(stderr)) {
      console.log(
        "live-window check: no auctions table yet (unmigrated database) — clear to deploy.",
      );
      process.exit(0);
    }
    couldNotTell(error);
  }

  const lead = minutesFrom(process.env["LIVE_WINDOW_LEAD_MINUTES"], DEFAULT_LEAD_MINUTES);
  const late = minutesFrom(process.env["LIVE_WINDOW_LATE_MINUTES"], DEFAULT_LATE_MINUTES);
  const days = daysFrom(process.env["LIVE_WINDOW_UNANNOUNCED_DAYS"], DEFAULT_UNANNOUNCED_DAYS);
  let imminent = [];
  let unannounced = [];
  try {
    imminent = ask(env, IMMINENT_QUERY, { lead, late });
    unannounced = ask(env, UNANNOUNCED_QUERY, { days });
  } catch (error) {
    // The same shape of exception as above, one migration later: a database
    // that predates 0095 has no announced starts to ask about. Anything else
    // is still "could not tell".
    const stderr = String(error?.stderr ?? "");
    if (!/column c\.auction_starts_at does not exist/.test(stderr)) {
      couldNotTell(error);
    }
  }

  const outcome = verdict({ live, imminent, unannounced, anyway: override, despiteUnannounced });
  if (outcome === "clear") {
    console.log(
      "live-window check: no auction is live or paused, none is announced to start " +
        `within ${String(lead)} minutes, and none created or changed in the last ${String(days)} days ` +
        "is waiting without a start time — clear to deploy.",
    );
    process.exit(0);
  }

  if (live.length > 0) {
    console.error(`\nLIVE WINDOW — ${String(live.length)} auction(s) in progress:\n`);
    for (const [name, status, competition] of live) {
      console.error(`  · ${competition ?? "?"} — ${name ?? "?"} (${status ?? "?"})`);
    }
  }
  if (imminent.length > 0) {
    console.error(`\nLIVE WINDOW — ${String(imminent.length)} auction(s) about to start:\n`);
    for (const [competition, startsIst] of imminent) {
      console.error(`  · ${competition ?? "?"} — announced for ${startsIst ?? "?"} IST`);
    }
  }
  if (unannounced.length > 0) {
    console.error(
      `\nLIVE WINDOW — ${String(unannounced.length)} auction(s) scheduled with NO start time:\n`,
    );
    for (const [competition, name, touchedIst] of unannounced) {
      console.error(
        `  · season "${competition ?? "?"}" — auction "${name ?? "?"}" (scheduled, no announced start; last changed ${touchedIst ?? "?"} IST)`,
      );
    }
    console.error(
      "\nWith no start time the organiser may press Start at any moment, so the\n" +
        "freeze cannot give it any lead time. Set the season's auction start time\n" +
        `(the ${String(lead)}-minute window then applies), or abort an auction that is not\n` +
        "going to happen. If you have checked it is not about to start, re-run with\n" +
        "DEPLOY_DESPITE_UNANNOUNCED=1 (workflow input deploy_despite_unannounced): it\n" +
        "waives this refusal only, never a live, paused or imminent auction.",
    );
  }
  if (outcome === "waived") {
    console.error(
      "\nDEPLOY_DESPITE_UNANNOUNCED=1 — nothing is live, paused or about to start;\n" +
        "proceeding past the auction(s) above with no start time on the operator's authority.\n",
    );
    process.exit(0);
  }
  console.error(
    "\nDeploying restarts the engine. It is the single writer and holds every lot\n" +
      "timer, so a restart mid-auction stops the countdown in the room. C-22 says\n" +
      "not during a live window.\n\n" +
      "Wait for the auction to complete, or — if the engine is ALREADY broken and\n" +
      "the deploy is the repair — re-run with DEPLOY_ANYWAY=1.\n",
  );

  if (outcome === "override") {
    console.error("DEPLOY_ANYWAY=1 — proceeding into a live window on the operator's authority.\n");
    process.exit(0);
  }
  if (despiteUnannounced) {
    console.error(
      "DEPLOY_DESPITE_UNANNOUNCED=1 was set, and it does NOT waive a live, paused or\n" +
        "about-to-start auction. Refusing.\n",
    );
  }
  process.exit(warnOnly ? 0 : 1);
}

// Imported by its tests; run by the deploy.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
