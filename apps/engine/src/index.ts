import { scrub } from "@desiauction/core";
import * as Sentry from "@sentry/node";

import { checkDb, db, sql } from "./db.js";
import { AuctionEngine } from "./engine-core.js";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { buildServer } from "./server.js";
import { acquireSingleWriterLease, type SingleWriterLease } from "./single-writer.js";

if (env.SENTRY_DSN !== undefined) {
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    release: env.APP_VERSION,
    tracesSampleRate: 0.1,
    /**
     * NOTHING LEAVES THIS PROCESS UNREDACTED (audit PA-1 §20).
     *
     * The pino loggers redact by key path, which does nothing for an error
     * MESSAGE — and `duplicate key ... Key (phone)=(+91...)` carries a phone
     * number in free text that Sentry would otherwise store verbatim with a
     * third party. `scrub` is shared by all three services so they cannot
     * disagree about what is sensitive.
     */
    beforeSend: (event) => scrub(event) as typeof event,
    // Transactions are NOT errors and never pass through beforeSend. Their
    // spans record outgoing URLs (url.full / url.query) — the SMS provider's
    // carries the one-time code and the mobile — and incoming paths that are
    // capability links. Same scrub, second door.
    beforeSendTransaction: (event) => scrub(event) as typeof event,
  });
}

// A dead process is safer than a lying one (§28, C-9 single-writer semantics).
async function die(reason: string, error: unknown): Promise<never> {
  logger.fatal({ err: error }, reason);
  await Sentry.flush(2000).catch(() => undefined);
  process.exit(1);
}

process.on("unhandledRejection", (error) => {
  void die("unhandled rejection", error);
});
process.on("uncaughtException", (error) => {
  void die("uncaught exception", error);
});

/*
 * CLAIM THE SINGLE-WRITER LEASE BEFORE ANYTHING ELSE STARTS.
 *
 * Nothing below — not the watchdog, not the socket hub, not the HTTP listener —
 * may run in a second instance, so the lease is taken before any of it exists.
 * A refusal exits(1) with a named reason, which is exactly what an orchestrator
 * should see when it has been asked to run a second writer.
 */
const lease: SingleWriterLease = await acquireSingleWriterLease(sql).catch((error: unknown) =>
  die("refusing to start: the single-writer lease is held elsewhere", error),
);

const engine = new AuctionEngine({
  db,
  logger,
  rateBurst: env.ENGINE_RATE_BURST,
  rateRefillPerSec: env.ENGINE_RATE_REFILL_PER_SEC,
  outageGraceMs: env.ENGINE_OUTAGE_GRACE_MS,
  onSnapshot: (auctionId, serialized, version) => {
    hub.broadcast(auctionId, serialized, version);
  },
});

const { server, hub } = buildServer({
  logger,
  version: env.APP_VERSION,
  checkDb,
  engine,
  engineSecret: env.ENGINE_SECRET,
  nodeEnv: env.NODE_ENV,
  allowedOrigins: env.ENGINE_ALLOWED_ORIGINS,
  maxSocketsPerRoom: env.WS_MAX_SOCKETS_PER_ROOM,
  maxSocketsPerIp: env.WS_MAX_SOCKETS_PER_IP,
  maxSpectatorSocketsPerIp: env.WS_MAX_SPECTATOR_SOCKETS_PER_IP,
  compressFrames: env.WS_COMPRESSION === "on",
  trustedProxies: env.TRUSTED_PROXY_COUNT,
});

// The watchdog cadence: 250ms timer authority (lot expiry, closing-soon) and
// 10s WS heartbeats.
//
// THERE IS NO 30s DEEP VERIFICATION, and this comment claimed there was for
// long enough to be believed (audit PA-1 §6). `engine.deepVerify` exists, is
// tested, and has never had a caller.
//
// It must not simply be put on a timer, which is the obvious repair and a
// dangerous one. It folds the log TWICE in parallel and compares bytes, then
// HALTS the auction on any difference. Run from a timer it races the command
// queue: two folds that straddle a commit legitimately differ, and the engine
// would halt a healthy live auction — the most expensive false positive this
// runtime can produce, in the one hour it exists for.
//
// Making it schedulable means running it THROUGH the per-auction FIFO queue, so
// it cannot observe a partial commit. That is a real change to the command
// union and belongs with the checkpointed-fold work, not here. Until then the
// determinism it checks is a code-level property, and it is already covered on
// every command by the rebuild-and-verify in `process`.
const TICK_MS = 250;
const tickTimer = setInterval(() => {
  const before = Date.now();
  engine.tick();
  const drift = Date.now() - before;
  if (drift > 1_000) {
    logger.warn({ driftMs: drift }, "watchdog tick ran long — possible stall/clock drift");
  }
}, TICK_MS);
const heartbeatTimer = setInterval(() => {
  hub.heartbeat();
}, 10_000);

/*
 * THE LEASE IS RE-ASSERTED, NOT ASSUMED.
 *
 * Taking the lock at boot proves we were alone THEN. If the reserved connection
 * drops and postgres.js reconnects underneath us, the advisory lock died with
 * the old session and another instance could take it while this process happily
 * keeps closing lots. A writer that cannot prove it is still the writer must
 * stop being one: losing the lease is fatal, because the alternative is two
 * gavels on one auction.
 */
const LEASE_CHECK_MS = 10_000;
const leaseTimer = setInterval(() => {
  void lease.verify().then((ok) => {
    if (!ok) {
      void die(
        "single-writer lease lost — another instance may now hold it",
        new Error("lease_lost"),
      );
    }
  });
}, LEASE_CHECK_MS);

server.addHook("onClose", (_instance, done) => {
  clearInterval(tickTimer);
  clearInterval(heartbeatTimer);
  clearInterval(leaseTimer);
  done();
});

// PX-11 reliability: graceful shutdown. On a deploy the orchestrator sends
// SIGTERM; without a handler the process is hard-killed after the grace period,
// dropping WebSocket clients abruptly. (The snapshot-recovery model tolerates a
// hard kill — proven by the restart-mid-auction e2e — so this is a clean drain,
// not a correctness fix.) server.close() fires the onClose hook that clears the
// timers; then flush Sentry and exit 0 so the platform records a clean stop.
let shuttingDown = false;
const SHUTDOWN_DEADLINE_MS = 8_000;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, "shutting down — draining connections");
    // Whatever happens in the drain, the lease goes back and the process
    // ends: a writer that neither serves nor exits blocks its replacement.
    setTimeout(() => {
      logger.warn({ signal }, "shutdown deadline reached — releasing the lease and exiting");
      void lease
        .release()
        .catch(() => undefined)
        .finally(() => {
          process.exit(0);
        });
    }, SHUTDOWN_DEADLINE_MS).unref();
    void server
      .close()
      .catch((error: unknown) => {
        logger.error({ err: error }, "error during close");
      })
      // Hand the lease back explicitly so the replacement instance can claim it
      // immediately, instead of waiting for this process's session to die.
      .finally(() => lease.release().catch(() => undefined))
      .finally(() => Sentry.flush(2000).catch(() => undefined))
      .finally(() => {
        process.exit(0);
      });
  });
}

/**
 * REHYDRATE THE AUCTIONS THAT ARE STILL RUNNING, BEFORE SERVING (PA-1 §6).
 *
 * The watchdog tick is the timer authority, and it only walks auctions RESIDENT
 * in memory (`this.states`). A restarted engine's map is empty, and an auction
 * only becomes resident when something touches it — a socket joining, a command
 * arriving, a diagnostics read.
 *
 * So after a deploy or a crash mid-lot, the lot's clock did not resume. It
 * waited. If every participant was watching rather than clicking — which is
 * exactly what a room does while a lot runs down — nothing touched the auction
 * and the countdown on every screen simply stopped. Correctness held (a bid
 * arriving late is still refused on its stamped arrival time), but the night
 * stalled until somebody poked it, and the `/readyz` comment described a replay
 * phase that did not exist.
 *
 * Restricted to `live` and `paused`: a scheduled auction has no running clock
 * and a terminal one has nothing to resume, so this is bounded by the number of
 * auctions genuinely in flight — in practice a handful, and zero most of the
 * time. Failures here are logged and not fatal; the old lazy path still works,
 * so a rehydration problem must not stop the engine from serving.
 */
async function rehydrateRunningAuctions(): Promise<void> {
  const { found, loaded } = await engine.rehydrate();
  if (found > 0) {
    logger.info({ found, loaded }, "rehydrated in-flight auctions — timers resumed");
  }
}

void rehydrateRunningAuctions()
  .catch((error: unknown) => {
    // Never fatal: the lazy load path still works, and an engine that refuses
    // to serve because it could not preload is strictly worse than one that
    // resumes a clock a moment late.
    logger.error({ err: error }, "auction rehydration failed — falling back to lazy load");
  })
  .finally(() => {
    // Loopback in development (audit 2026-12, SEC-S1): a dev engine on a laptop
    // must not answer the café Wi-Fi. The image sets NODE_ENV=production, so
    // containers still bind every interface, as the compose network needs.
    const host = env.NODE_ENV === "development" ? "127.0.0.1" : "0.0.0.0";
    server.listen({ host, port: env.PORT }).catch((error: unknown) => {
      void die("engine failed to bind", error);
    });
  });

logger.info({ port: env.PORT }, "auction engine online — single writer, server time only");
