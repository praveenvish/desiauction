import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import {
  acceptOwnerInvite,
  claimPaddle,
  closeLot,
  addOwnerToPractice,
  grantPaddle,
  inviteOwner,
  revokeOwnerInvite,
  issuePaddle,
  markLotClosingSoon,
  placeBid,
  queueAllLots,
  recoverAuction,
  releasePaddle,
  transitionAuction,
  transitionLot,
  undoLastAction,
  type AuctionRecord,
} from "@desiauction/auction";
import { buildLiveSnapshot } from "@desiauction/auction";
import {
  canonicalJson,
  isAuctionCommandType,
  type AuctionCommandEnvelope,
  type AuctionSnapshot,
  type CommandAck,
} from "@desiauction/core";
import { auctionEvents, auctions, paddles, type Db } from "@desiauction/db";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";

// THE AUCTION ENGINE CORE (M-IP4-2). The single mutation authority for live
// auctions: every command enters a PER-AUCTION FIFO queue and is processed
// strictly serially — the single writer is now a fact of the process, not just
// a database constraint. After every mutation the engine re-folds the event
// log (core's pure reducer), verifies the row projections against it, rebuilds
// the immutable AuctionSnapshot and broadcasts it. Any integrity failure —
// replay error, projection mismatch, snapshot indeterminism — HALTS the
// auction fail-closed: commands are rejected until RecoverAuction heals it.

/** Timer-driven mutations are attributed to the engine itself (valid char 26). */
export const ENGINE_ACTOR = "00000000000000000000000000";

/** Internal, engine-enqueued command types — never accepted from transport. */
type InternalCommandType = "_TimerClose" | "_ClosingSoon" | "_OutagePause";

/**
 * PER-ACTOR RATE LIMIT (audit 2026-08-18, P2-2).
 *
 * There was no limit anywhere on the command path. Every command — including a
 * REJECTED one — appends an event, writes an audit row, and makes the engine
 * re-fold the entire event log and broadcast to every socket in the room. So a
 * single participant sending junk made the night quadratically slower for
 * everyone, and the per-auction FIFO queue meant their traffic sat in front of
 * real bids.
 *
 * A token bucket, not a hard window: bidding genuinely IS bursty near the
 * hammer, and a fixed window would refuse the exact moment the product exists
 * for. BURST covers a flurry of legitimate taps; REFILL_PER_SEC is the
 * sustained rate. The engine's own timer commands are never metered.
 */
/*
 * The numbers, and why they are this generous.
 *
 * The limit exists to stop SUSTAINED abuse — the pattern where one participant
 * makes the event log grow quadratically for everyone — not to police normal
 * play. A real conductor issues a few commands a second at the gavel; a bidder
 * in a frenzy taps maybe five. So the ceiling can sit an order of magnitude
 * above human behaviour and still turn an unbounded spam loop into a bounded
 * trickle, which is the whole point.
 *
 * Set too tight, this becomes its own outage: the first draft used 30/10 and
 * refused a legitimate conductor sequence in the engine's own integration
 * suite. A rate limit that fires on correct usage is worse than none, because
 * it fails in the one hour the product exists for.
 *
 * Tunable without a deploy, because the right number is an operational fact we
 * will only learn from a real auction night.
 */
const DEFAULT_RATE_BURST = 200;
const DEFAULT_RATE_REFILL_PER_SEC = 50;

/**
 * HOW MANY REFUSED BIDS ONE ACTOR MAY WRITE TO THE LEDGER (audit 2026-12 ARCH-07).
 *
 * Every refused bid wrote a BidRejected event, for ever, and the meter above
 * allows 50 commands a second: one owner repeating a bid below the current
 * price stored 6,000 refusals in five minutes, and every later command of the
 * night re-reads them. Past this budget a refusal is still answered with its
 * real reason, but it is not written. A bidder in a real bidding war is
 * refused a handful of times a lot, far inside it; accepted bids never touch
 * it, so it can never refuse or delay a bid that would have been accepted.
 */
const REFUSAL_RECORD_BURST = 30;

/**
 * How soon after loading an auction a deadline still counts as missed (audit
 * 2026-12 review of ARCH-02). An engine back 300 ms before a lot's deadline
 * was "running" when it passed, yet nobody could bid in those 300 ms: owners'
 * screens were still reconnecting and their bids during the outage had been
 * refused. Env ENGINE_OUTAGE_GRACE_MS.
 */
const DEFAULT_OUTAGE_GRACE_MS = 10_000;
const REFUSAL_RECORD_PER_SEC = 1;

/**
 * BOUNDED RESIDENCY (audit 2026-08-26, P3-1).
 *
 * Every one of the engine's maps grew and never shrank: one rate-limit bucket
 * per distinct actor for the life of the process, one full snapshot per auction
 * ever touched, and a queue/pending entry beside it. Only `reset()` — a test and
 * ops surface — ever emptied them. On a long-lived host that is a slow leak
 * measured in snapshots, and the biggest objects in it belong to auctions that
 * finished weeks ago.
 *
 * Both sweeps are RESTART-EQUIVALENT: whatever they drop, the next touch
 * rebuilds from the event log (auctions) or from a full bucket (actors), which
 * is exactly the state a redeploy would leave behind. That is the safety
 * argument the whole eviction rests on, and it is why the guards below are
 * deliberately paranoid — a wrongly evicted auction mid-night is a P0, while a
 * wrongly RETAINED one is only memory.
 *
 * No new timer: the sweep rides the watchdog tick that already runs, throttled
 * to its own cadence, and `allow()` triggers it too so an engine whose tick is
 * not running (tests, an idle process) still reclaims.
 */
const BUCKET_IDLE_TTL_MS = 10 * 60_000;
const TERMINAL_RESIDENCY_TTL_MS = 15 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

/**
 * The statuses after which nothing can legally change again. Note what is NOT
 * here: `live` and `paused` (the auction is in progress) and `scheduled` (it is
 * about to be) — those states are never evicted at any age.
 */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["completed", "reconciled", "abandoned"]);

interface Bucket {
  tokens: number;
  lastMs: number;
}

/**
 * The idempotency key: actor AND command id.
 *
 * NUL separates the two so no actor/id pair can be spelled two ways. The
 * engine's own commands are attributed to ENGINE_ACTOR, which the transport
 * cannot claim (the web tier sets `actor` server-side from the session, and
 * the id shape is pinned in server.ts), so the internal timer namespace is
 * unaddressable from outside.
 */
function ackKeyOf(envelope: { actor: string; commandId: string }): string {
  return `${envelope.actor}\u0000${envelope.commandId}`;
}

interface QueuedCommand extends Omit<AuctionCommandEnvelope, "type"> {
  type: AuctionCommandEnvelope["type"] | InternalCommandType;
}

/** Per-auction operational counters (M-IP4-3 diagnostics — read-only surface). */
export interface EngineStats {
  processed: number;
  accepted: number;
  rejected: number;
  totalProcessMs: number;
  lastProcessMs: number;
  maxProcessMs: number;
  /** Millis when this auction loaded into the engine (throughput window). */
  loadedAtMs: number;
  lastCommandAtMs: number;
  /** Last event-log fold + snapshot rebuild duration. */
  lastReplayMs: number;
  /** Last RecoverAuction (replay → diff → heal) duration. */
  lastRecoveryMs: number;
  /** Rebuild start → broadcast handoff. */
  lastBroadcastLatencyMs: number;
  snapshotHash: string;
  projectionHash: string;
  eventCount: number;
}

export interface AuctionState {
  record: AuctionRecord;
  snapshot: AuctionSnapshot | null; // null only while halted at load
  serialized: string;
  version: number;
  /** Fail-closed flag: non-null halts every command except RecoverAuction. */
  halted: string | null;
  acks: Map<string, CommandAck>;
  stats: EngineStats;
  /**
   * Last time anything asked for this auction — a command, a socket joining,
   * a diagnostics read: every one of them goes through `ensureAuction`. Stamped
   * on the ENGINE's clock (the injectable one), not the wall clock the stats
   * use, so residency and diagnostics never compare across two time axes.
   */
  lastTouchMs: number;
  /** A rebuild after a failed command failed too: `version` may trail the log. */
  behind?: boolean;
  /**
   * The lot that was already on the clock when this process loaded the
   * auction (boot rehydration or a later lazy load), and when it loaded it.
   * Only this lot can be outage-paused; a lot this process opened never is.
   */
  inheritedLot?: { lotId: string; endsAtMs: number; loadedAtMs: number };
}

/** What the engine is currently holding in memory (audit 2026-08-26, P3-1). */
export interface EngineResidency {
  /** Auctions resident right now. */
  auctions: number;
  /** Rate-limit buckets resident right now. */
  buckets: number;
  evictedAuctions: number;
  evictedBuckets: number;
}

/** The read-only diagnostics view (never exposes snapshot payloads or secrets). */
export interface AuctionDiagnostics {
  auctionId: string;
  auctionStatus: string | null;
  version: number;
  eventCount: number;
  /** Epoch ms of the last command processed for this auction; 0 = none (audit 2026-12 ARCH-S2). */
  lastCommandAtMs: number;
  halted: string | null;
  queueDepth: number;
  processed: number;
  accepted: number;
  rejected: number;
  avgProcessMs: number;
  lastProcessMs: number;
  maxProcessMs: number;
  commandsPerMinute: number;
  lastReplayMs: number;
  lastRecoveryMs: number;
  lastBroadcastLatencyMs: number;
  snapshotHash: string;
  projectionHash: string;
  recoveries: number;
  watchdog: { lastTickMs: number; tickDriftMs: number; stalled: boolean };
}

export interface EngineDeps {
  db: Db;
  logger: FastifyBaseLogger;
  /** Broadcast hook — the WS hub subscribes; tests observe. */
  onSnapshot: (auctionId: string, serialized: string, version: number) => void;
  /** Per-actor command rate limit; defaults are sized well above human play. */
  rateBurst?: number;
  rateRefillPerSec?: number;
  nowMs?: () => number;
  /** Outage-pause grace after load (ms); see `tick`. Default 10 s. */
  outageGraceMs?: number;
}

const ACK_CACHE_LIMIT = 512;

/**
 * The web tier abandons a command at 2s (engine-client.ts AbortSignal). The
 * post-command rebuild re-folds the whole event log to re-verify integrity —
 * a deliberate O(events) invariant, not a bug — so per-command cost grows with
 * the night. At beta scale (one lot on the block, a few thousand events) it
 * stays well under budget; this warns LONG before it approaches 2s, so the
 * degradation is caught and a checkpoint-fold fast-follow can be scheduled
 * rather than discovered by a stalled bid (PRR P1-5, monitored risk).
 */
const SLOW_COMMAND_WARN_MS = 1_000;

function freshStats(nowMs: number): EngineStats {
  return {
    processed: 0,
    accepted: 0,
    rejected: 0,
    totalProcessMs: 0,
    lastProcessMs: 0,
    maxProcessMs: 0,
    loadedAtMs: nowMs,
    lastCommandAtMs: 0,
    lastReplayMs: 0,
    lastRecoveryMs: 0,
    lastBroadcastLatencyMs: 0,
    snapshotHash: "",
    projectionHash: "",
    eventCount: 0,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class AuctionEngine {
  private readonly states = new Map<string, AuctionState>();
  private readonly buckets = new Map<string, Bucket>();
  private readonly refusalBuckets = new Map<string, Bucket>();
  private readonly rateBurst: number;
  private readonly rateRefillPerSec: number;
  private readonly queues = new Map<string, Promise<unknown>>();
  /**
   * ONE LOAD PER AUCTION, SHARED BY EVERYONE WHO ASKS WHILE IT RUNS.
   *
   * `ensureAuction` is the first touch after a restart, and after a restart the
   * first touches arrive together: every screen in the room reconnects its
   * socket (each join loads) while the auctioneer's next command loads too.
   * Without this map each of them built its OWN state from the event log and
   * the last one to finish was installed — so a join whose replay started
   * before a command appended could land after it and put the pre-command
   * snapshot back. The command had executed on a state that was no longer
   * resident: the room saw the lot open, the engine's clock did not, and the
   * next bid ran against a stale version and came back `command_failed`.
   *
   * Found by the cross-browser e2e (live-auction / conduct-ceremony restart
   * steps): Firefox and WebKit reconnect on a different beat from Chromium,
   * which is all it took to reorder the loads.
   */
  private readonly loading = new Map<string, Promise<AuctionState | null>>();
  /** Bumped by every `reset()`, so a load that straddles one knows it is stale. */
  private resetGeneration = 0;
  /** Commands enqueued but not yet finished — the diagnostics queue depth. */
  private readonly pending = new Map<string, number>();
  /** The log's last seq when the in-flight command started (ARCH-04 lookup). */
  private readonly seqBefore = new Map<string, number>();
  private readonly deps: EngineDeps;
  private readonly now: () => number;
  private lastBucketSweepMs = 0;
  private lastStateSweepMs = 0;
  private evictedAuctions = 0;
  private evictedBuckets = 0;
  public lastTickMs = 0;
  public tickDriftMs = 0;
  /**
   * When this engine started keeping the clock (see `tick`, audit 2026-12
   * ARCH-02). The engine is constructed only after it holds the single-writer
   * lease, so before this instant no engine could have closed a lot.
   */
  private readonly bootMs: number;
  private readonly outageGraceMs: number;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.now = deps.nowMs ?? (() => Date.now());
    this.bootMs = this.now();
    this.outageGraceMs = deps.outageGraceMs ?? DEFAULT_OUTAGE_GRACE_MS;
    this.rateBurst = deps.rateBurst ?? DEFAULT_RATE_BURST;
    this.rateRefillPerSec = deps.rateRefillPerSec ?? DEFAULT_RATE_REFILL_PER_SEC;
  }

  /**
   * Spend one token for this actor. Returns false when the actor is over their
   * sustained rate — the command is refused BEFORE it reaches the queue, so it
   * costs no fold, no broadcast and no head-of-line time.
   */
  /**
   * The actor's refusal-record budget (ARCH-07): `spend` false only asks
   * whether a token is there; true takes it.
   */
  private refusalBudget(actor: string, spend: boolean): boolean {
    const now = this.now();
    const bucket = this.refusalBuckets.get(actor) ?? { tokens: REFUSAL_RECORD_BURST, lastMs: now };
    const elapsedMs = Math.max(0, now - bucket.lastMs);
    bucket.tokens = Math.min(
      REFUSAL_RECORD_BURST,
      bucket.tokens + (elapsedMs / 1000) * REFUSAL_RECORD_PER_SEC,
    );
    bucket.lastMs = now;
    const available = bucket.tokens >= 1;
    if (spend && available) {
      bucket.tokens -= 1;
    }
    this.refusalBuckets.set(actor, bucket);
    return available;
  }

  private allow(actor: string): boolean {
    const now = this.now();
    this.sweepBuckets(now);
    const bucket = this.buckets.get(actor) ?? { tokens: this.rateBurst, lastMs: now };
    /*
     * TIME THAT WENT BACKWARDS REFILLS NOTHING — AND TAKES NOTHING AWAY.
     *
     * The elapsed time was used as it came, and a wall clock can step back: an
     * NTP correction, a VM resumed from a pause. A negative elapsed time made
     * the "refill" a DEBIT of fifty tokens for every second of the step, so a
     * four-second correction emptied a full bucket and every bidder in every
     * room was refused `rate_limited` until it refilled — for having done
     * nothing. Found by the integrity fuzz (invariants-fuzz), whose clock
     * stepped back between lots and lost a third of its bids to the meter.
     */
    const elapsedMs = Math.max(0, now - bucket.lastMs);
    const refilled = Math.min(
      this.rateBurst,
      bucket.tokens + (elapsedMs / 1000) * this.rateRefillPerSec,
    );
    bucket.lastMs = now;
    if (refilled < 1) {
      bucket.tokens = refilled;
      this.buckets.set(actor, bucket);
      return false;
    }
    bucket.tokens = refilled - 1;
    this.buckets.set(actor, bucket);
    return true;
  }

  /** What the engine is holding, and what it has reclaimed (read-only). */
  residency(): EngineResidency {
    return {
      auctions: this.states.size,
      buckets: this.buckets.size,
      evictedAuctions: this.evictedAuctions,
      evictedBuckets: this.evictedBuckets,
    };
  }

  /**
   * Reclaim the meter for actors who have gone home. Amortized to once a
   * minute however hot the command path is, and driven by the meter's own path
   * plus the watchdog — never by a timer of its own.
   *
   * A bucket is dropped ONLY when it has refilled to the full burst, because a
   * full bucket and a missing bucket are the same thing: `allow()` mints a
   * missing one at exactly `rateBurst`. An actor who still owes tokens is
   * therefore kept however long they idle — reclaiming them would hand a
   * spammer their burst back, which is the one thing this must never do.
   */
  private sweepBuckets(nowMs: number): void {
    if (nowMs - this.lastBucketSweepMs < SWEEP_INTERVAL_MS) {
      return;
    }
    this.lastBucketSweepMs = nowMs;
    for (const [actor, bucket] of this.buckets) {
      const idleMs = Math.max(0, nowMs - bucket.lastMs);
      if (idleMs < BUCKET_IDLE_TTL_MS) {
        continue;
      }
      const refilled = bucket.tokens + (idleMs / 1000) * this.rateRefillPerSec;
      if (refilled < this.rateBurst) {
        continue; // still in debt — keep metering them
      }
      this.buckets.delete(actor);
      this.evictedBuckets += 1;
    }
    // Same rule for the refusal budget: only a full bucket is dropped.
    for (const [actor, bucket] of this.refusalBuckets) {
      const idleMs = Math.max(0, nowMs - bucket.lastMs);
      if (bucket.tokens + (idleMs / 1000) * REFUSAL_RECORD_PER_SEC >= REFUSAL_RECORD_BURST) {
        this.refusalBuckets.delete(actor);
      }
    }
  }

  /**
   * Reclaim finished auctions. Deleting while iterating a Map is well defined.
   *
   * The WATCHDOG drives this and nothing else does: sweeping from the command
   * path would let a command evict the very auction it is a microsecond from
   * loading — never wrong (the load rebuilds it) but a snapshot thrown away for
   * nothing, and a needlessly confusing thing to read in a log.
   */
  private sweepStates(nowMs: number): void {
    if (nowMs - this.lastStateSweepMs < SWEEP_INTERVAL_MS) {
      return;
    }
    this.lastStateSweepMs = nowMs;
    for (const [auctionId, state] of this.states) {
      if (!this.evictable(auctionId, state, nowMs)) {
        continue;
      }
      // Consistently, or not at all: the snapshot, the queue tail, the depth
      // counter and the ack cache (which lives inside the state) go together.
      // Half an eviction — a dropped state with a live queue tail behind it —
      // would let the next command run beside the old one and break the single
      // writer, so these four lines are one operation.
      this.states.delete(auctionId);
      this.queues.delete(auctionId);
      this.pending.delete(auctionId);
      this.evictedAuctions += 1;
      this.deps.logger.info({ auctionId }, "auction evicted from memory — idle and terminal");
    }
  }

  /**
   * THE INVARIANT: an eviction must be indistinguishable from a restart.
   *
   * That holds only when nothing is in flight and nothing more can happen, so
   * every one of these guards must pass:
   *
   *  1. Not halted, and holding a snapshot. A halted auction is EVIDENCE an
   *     operator is looking at, and its recovery is still pending.
   *  2. Terminal status. A `live` or `paused` auction is mid-night and may take
   *     a command in the next millisecond; `scheduled` is about to be one.
   *     This is the guard that makes a mid-auction eviction unreachable.
   *  3. Nothing pending. A depth of zero means every enqueued command has run
   *     its `finally`, so the queue tail is settled and dropping it cannot
   *     orphan work or admit a second writer. `submit()` increments this depth
   *     synchronously, before any await, so a command is either counted here or
   *     has not been accepted yet — and one that arrives later simply reloads
   *     the auction from the log.
   *  4. Quiet for the TTL. Every command, socket join and diagnostics read
   *     touches `lastTouchMs`, so a finished auction people are still watching
   *     stays resident.
   */
  private evictable(auctionId: string, state: AuctionState, nowMs: number): boolean {
    if (state.halted !== null || state.snapshot === null) {
      return false;
    }
    if (!TERMINAL_STATUSES.has(state.snapshot.auctionStatus)) {
      return false;
    }
    if ((this.pending.get(auctionId) ?? 0) > 0) {
      return false;
    }
    return nowMs - state.lastTouchMs >= TERMINAL_RESIDENCY_TTL_MS;
  }

  async submit(envelope: AuctionCommandEnvelope): Promise<CommandAck> {
    if (!isAuctionCommandType(envelope.type)) {
      return this.reject(envelope, "unknown_command", 0);
    }
    // Metered BEFORE the queue: a refused command must not cost a fold, a
    // broadcast, or a place in front of somebody's bid.
    if (!this.allow(envelope.actor)) {
      this.deps.logger.warn({ actor: envelope.actor }, "actor rate limited");
      return this.reject(envelope, "rate_limited", 0);
    }
    // ARRIVAL TIME IS STAMPED HERE, at the boundary, and never again. Whatever
    // the queue does next, a bid that beat the hammer keeps having beaten it.
    return this.enqueue({ receivedAtMs: this.now(), ...envelope });
  }

  private enqueue(envelope: QueuedCommand): Promise<CommandAck> {
    const tail = this.queues.get(envelope.auctionId) ?? Promise.resolve();
    this.pending.set(envelope.auctionId, (this.pending.get(envelope.auctionId) ?? 0) + 1);
    const next = tail
      .then(() => this.process(envelope))
      .catch(async (error: unknown) => {
        this.deps.logger.error({ err: error, commandId: envelope.commandId }, "command failed");
        /**
         * A THROW IS NOT A HALT, AND SAYING SO WAS WRONG TWICE (audit PA-1 §6).
         *
         * This answered `engine_halted` — the one state that means the ledger
         * and the projections disagreed and NOTHING will be accepted until an
         * organizer runs Recover. Its copy says precisely that. But the engine
         * reaching here has not halted: `state.halted` is untouched and the
         * very next command will be served. A dropped database connection told
         * an auctioneer to run engine recovery mid-auction.
         *
         * Second, the write may well have COMMITTED before the throw — the
         * transaction commits, then something after it fails — so the
         * in-memory snapshot can now be behind the database, and every client
         * in the room is looking at it. Nothing rebuilt it, because `process`
         * never reached its rebuild. So rebuild here, before answering: the
         * room must not keep rendering a state the database has moved past.
         */
        const state = this.states.get(envelope.auctionId);
        try {
          if (state !== undefined) {
            await this.rebuild(state, envelope.auctionId);
          }
        } catch (rebuildError: unknown) {
          // If the rebuild ALSO fails the engine cannot prove its own state,
          // which is the genuine article — leave it to the halt machinery
          // rather than papering over it here. Marked, so the next command
          // catches up first (`process`) instead of trusting a stale version.
          if (state !== undefined) {
            state.behind = true;
          }
          this.deps.logger.error({ err: rebuildError }, "rebuild after command failure failed");
        }
        // Third (audit 2026-12 ARCH-04): if it committed, SAY so. A bid that
        // is in the ledger was answered `command_failed`, and an owner who
        // believed it could later dispute a purchase they "did not make".
        const seqBefore = this.seqBefore.get(envelope.auctionId);
        this.seqBefore.delete(envelope.auctionId);
        // A dropped connection takes its pool siblings with it, so the first
        // query after one often fails too: a few short retries, well inside
        // the web tier's two-second budget.
        if (state !== undefined && seqBefore !== undefined) {
          for (const delayMs of [0, 100, 300]) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            try {
              const recorded = await this.recordedOutcome(envelope, seqBefore, state.version);
              if (recorded !== null) {
                this.deps.logger.warn(
                  { commandId: envelope.commandId, accepted: recorded.accepted },
                  "command failed after it was recorded — answering with the recorded outcome",
                );
                return this.remember(state, ackKeyOf(envelope), recorded);
              }
              break; // nothing recorded: `command_failed` is the truth
            } catch (lookupError: unknown) {
              // Still no database: if the retries run out the outcome is
              // genuinely unknown, and the answer below says exactly that.
              this.deps.logger.error({ err: lookupError }, "outcome lookup after failure failed");
            }
          }
        }
        return this.reject(
          envelope,
          "command_failed",
          this.states.get(envelope.auctionId)?.version ?? 0,
        );
      })
      .finally(() => {
        const depth = (this.pending.get(envelope.auctionId) ?? 1) - 1;
        this.pending.set(envelope.auctionId, Math.max(0, depth));
      });
    // The chain never breaks: failures resolve to rejections, the tail advances.
    this.queues.set(
      envelope.auctionId,
      next.catch(() => undefined),
    );
    return next;
  }

  private reject(envelope: QueuedCommand, reason: string, version: number): CommandAck {
    return { commandId: envelope.commandId, accepted: false, reason, version };
  }

  /**
   * WHAT A FAILED COMMAND ACTUALLY WROTE (audit 2026-12 ARCH-04).
   *
   * The events do not carry the transport's commandId, but they do not need
   * to: commands run one at a time per auction and the engine is the only
   * writer, so every event after `seqBefore` (the log's last seq when this
   * command started) by this command's actor was written by this command.
   * `seqBefore` is trustworthy because `process` catches up first whenever
   * an earlier rebuild failed (`behind`). Nothing found means nothing was
   * recorded, and the caller answers `command_failed` as before.
   *
   * The ack is rebuilt the way `execute` would have built it, including the
   * fields callers read back (bid id, invite id, queued count, undo target).
   */
  private async recordedOutcome(
    envelope: QueuedCommand,
    seqBefore: number,
    version: number,
  ): Promise<CommandAck | null> {
    const rows = await this.deps.db
      .select({
        seq: auctionEvents.seq,
        type: auctionEvents.type,
        actor: auctionEvents.actor,
        payload: auctionEvents.payload,
      })
      .from(auctionEvents)
      .where(and(eq(auctionEvents.auctionId, envelope.auctionId), gt(auctionEvents.seq, seqBefore)))
      .orderBy(asc(auctionEvents.seq));
    const mine = rows.filter((row) => row.actor === envelope.actor);
    if (mine.length === 0) {
      return null;
    }
    // A Recover that threw proved nothing, whatever else this actor wrote:
    // only its own AuctionRecovered event says it ran (audit 2026-12 review).
    if (
      envelope.type === "RecoverAuction" &&
      !mine.some((row) => row.type === "AuctionRecovered")
    ) {
      return null;
    }
    const last = rows.at(-1)?.seq ?? version;
    const ack: CommandAck = {
      commandId: envelope.commandId,
      accepted: true,
      version: Math.max(version, last),
    };
    const payloadOf = (type: string): Record<string, unknown> | undefined =>
      mine.find((row) => row.type === type)?.payload as Record<string, unknown> | undefined;
    const rejectedBid = payloadOf("BidRejected");
    if (rejectedBid !== undefined) {
      return { ...ack, accepted: false, reason: String(rejectedBid["code"]) };
    }
    const bid = payloadOf("BidAccepted");
    if (bid !== undefined) {
      return {
        ...ack,
        bidId: String(bid["bidId"]),
        amount: Number(bid["amount"]),
        extended: mine.some((row) => row.type === "TimerExtended"),
      };
    }
    const invited = payloadOf("OwnerInvited");
    if (invited !== undefined) {
      return { ...ack, reason: `invite:${String(invited["inviteId"])}` };
    }
    const joined = payloadOf("OwnerAccepted");
    if (joined !== undefined) {
      return { ...ack, reason: `team:${String(joined["teamId"])}` };
    }
    const reopened = payloadOf("LotReopened");
    if (reopened !== undefined) {
      return {
        ...ack,
        reason: `reopened:${String(reopened["lotId"])}@${String(reopened["compensatesSeq"])}`,
      };
    }
    if (envelope.type === "QueueLots") {
      return {
        ...ack,
        reason: `queued:${String(mine.filter((row) => row.type === "LotQueued").length)}`,
      };
    }
    const recovered = payloadOf("AuctionRecovered");
    if (recovered !== undefined) {
      const divergences = Number(recovered["divergences"]);
      return { ...ack, reason: divergences > 0 ? `healed:${String(divergences)}` : "verified:0" };
    }
    return ack;
  }

  /**
   * REHYDRATE THE AUCTIONS THAT ARE STILL RUNNING (audit PA-1 §6).
   *
   * `tick()` is the timer authority and it only walks auctions RESIDENT in
   * `this.states`. A restarted engine's map is empty, and an auction becomes
   * resident only when something touches it — a socket joining, a command, a
   * diagnostics read. So after a deploy or a crash mid-lot the lot's clock did
   * not resume: it waited. If everyone in the room was watching rather than
   * clicking — which is what a room does while a lot runs down — nothing
   * touched the auction and every countdown simply stopped.
   *
   * Correctness held throughout (a late bid is still refused on its stamped
   * arrival time), but the night stalled until somebody poked it.
   *
   * `live` and `paused` only: a scheduled auction has no running clock and a
   * terminal one has nothing to resume, so this is bounded by what is genuinely
   * in flight — a handful at most, and zero most of the time. One auction
   * failing to load must not stop the others, or a single bad row would keep
   * the whole platform's timers down.
   */
  async rehydrate(): Promise<{ found: number; loaded: number }> {
    const rows = await this.deps.db
      .select({ id: auctions.id })
      .from(auctions)
      .where(inArray(auctions.status, ["live", "paused"]));
    let loaded = 0;
    for (const row of rows) {
      try {
        if ((await this.ensureAuction(row.id)) !== null) {
          loaded += 1;
        }
      } catch (error: unknown) {
        this.deps.logger.error({ err: error, auctionId: row.id }, "rehydrate failed for auction");
      }
    }
    return { found: rows.length, loaded };
  }

  /** Load (or reload) an auction: replay-on-load IS the recovery path. */
  async ensureAuction(auctionId: string): Promise<AuctionState | null> {
    const existing = this.states.get(auctionId);
    if (existing !== undefined) {
      // The single point every command, every socket join and every diagnostics
      // read passes through — so it is the one place residency is stamped.
      existing.lastTouchMs = this.now();
      return existing;
    }
    // Join a load already in flight rather than racing it (see `loading`).
    let inFlight = this.loading.get(auctionId);
    if (inFlight === undefined) {
      inFlight = this.install(auctionId);
      this.loading.set(auctionId, inFlight);
    }
    return inFlight;
  }

  /**
   * Build from the log, then make it resident — unless a `reset()` landed while
   * the build was running. A build that started before a reset may predate
   * commands the reset let through, so it is thrown away and the auction loads
   * again rather than installing a snapshot the log has already moved past.
   */
  private async install(auctionId: string): Promise<AuctionState | null> {
    const generation = this.resetGeneration;
    const state = await this.load(auctionId);
    if (this.resetGeneration !== generation) {
      return this.ensureAuction(auctionId);
    }
    this.loading.delete(auctionId);
    if (state !== null) {
      // Boot rehydration and a lazy load after it (say, rehydration failed)
      // both come through here: whatever lot is on the clock right now was
      // not watched by this process until this instant.
      const lot = state.snapshot?.currentLot;
      if (
        state.snapshot?.auctionStatus === "live" &&
        lot !== null &&
        lot !== undefined &&
        lot.endsAtMs !== null
      ) {
        state.inheritedLot = { lotId: lot.lotId, endsAtMs: lot.endsAtMs, loadedAtMs: this.now() };
      }
      this.states.set(auctionId, state);
    }
    return state;
  }

  /** Replay one auction from its event log. Builds only — `install` makes it resident. */
  private async load(auctionId: string): Promise<AuctionState | null> {
    const record = await this.loadRecord(auctionId);
    if (record === null) {
      return null;
    }
    const stats = freshStats(Date.now());
    const replayStart = performance.now();
    const built = await buildLiveSnapshot(this.deps.db, record);
    stats.lastReplayMs = performance.now() - replayStart;
    if (!built.ok) {
      const state: AuctionState = {
        record,
        snapshot: null,
        serialized: "",
        version: 0,
        halted: `replay_failed:${built.reason}@${String(built.atSeq)}`,
        acks: new Map(),
        stats,
        lastTouchMs: this.now(),
      };
      this.deps.logger.error(
        { auctionId, reason: built.reason, atSeq: built.atSeq },
        "REPLAY FAILED — auction halted",
      );
      return state;
    }
    stats.snapshotHash = sha256(built.serialized);
    stats.projectionHash = sha256(canonicalJson(built.projection));
    stats.eventCount = built.projection.eventCount;
    const state: AuctionState = {
      record,
      snapshot: built.snapshot,
      serialized: built.serialized,
      version: built.snapshot.version,
      halted:
        built.divergences.length > 0 ? `projection_mismatch:${built.divergences.join("; ")}` : null,
      acks: new Map(),
      stats,
      lastTouchMs: this.now(),
    };
    if (state.halted !== null) {
      this.deps.logger.error(
        { auctionId, divergences: built.divergences },
        "PROJECTION MISMATCH — auction halted",
      );
    }
    return state;
  }

  private async loadRecord(auctionId: string): Promise<AuctionRecord | null> {
    const [row] = await this.deps.db
      .select({
        id: auctions.id,
        orgId: auctions.orgId,
        competitionId: auctions.competitionId,
        name: auctions.name,
        status: auctions.status,
        config: auctions.config,
        kind: auctions.kind,
      })
      .from(auctions)
      .where(eq(auctions.id, auctionId))
      .limit(1);
    return row === undefined ? null : { ...row, config: row.config as AuctionRecord["config"] };
  }

  /** Await the drain of an auction's command queue (tests, graceful shutdown). */
  async settle(auctionId: string): Promise<void> {
    await this.queues.get(auctionId);
  }

  /**
   * Drop in-memory state (test/ops surface — equivalent to a process restart).
   *
   * Every map that keys on the auction goes together, `pending` included: a
   * depth counter left behind after its queue was dropped reports a phantom
   * backlog to diagnostics for ever (audit 2026-08-26). A full reset also
   * empties the meter, because a restart would.
   */
  reset(auctionId?: string): void {
    this.resetGeneration += 1;
    if (auctionId !== undefined) {
      this.states.delete(auctionId);
      this.queues.delete(auctionId);
      this.pending.delete(auctionId);
      this.loading.delete(auctionId);
    } else {
      this.states.clear();
      this.queues.clear();
      this.pending.clear();
      this.loading.clear();
      this.buckets.clear();
      this.refusalBuckets.clear();
    }
  }

  snapshotOf(auctionId: string): AuctionState | undefined {
    return this.states.get(auctionId);
  }

  /** The read-only diagnostics projection (M-IP4-3) — no payloads, no secrets. */
  diagnosticsOf(auctionId: string): AuctionDiagnostics | null {
    const state = this.states.get(auctionId);
    if (state === undefined) {
      return null;
    }
    const stats = state.stats;
    const now = Date.now();
    const windowMs = Math.max(1, now - stats.loadedAtMs);
    return {
      auctionId,
      auctionStatus: state.snapshot?.auctionStatus ?? null,
      version: state.version,
      eventCount: stats.eventCount,
      lastCommandAtMs: stats.lastCommandAtMs,
      halted: state.halted,
      queueDepth: this.pending.get(auctionId) ?? 0,
      processed: stats.processed,
      accepted: stats.accepted,
      rejected: stats.rejected,
      avgProcessMs: stats.processed > 0 ? stats.totalProcessMs / stats.processed : 0,
      lastProcessMs: stats.lastProcessMs,
      maxProcessMs: stats.maxProcessMs,
      commandsPerMinute: (stats.processed * 60_000) / windowMs,
      lastReplayMs: stats.lastReplayMs,
      lastRecoveryMs: stats.lastRecoveryMs,
      lastBroadcastLatencyMs: stats.lastBroadcastLatencyMs,
      snapshotHash: stats.snapshotHash,
      projectionHash: stats.projectionHash,
      recoveries: state.snapshot?.recoveries ?? 0,
      watchdog: {
        lastTickMs: this.lastTickMs,
        tickDriftMs: this.tickDriftMs,
        stalled: this.lastTickMs !== 0 && Date.now() - this.lastTickMs > 5_000,
      },
    };
  }

  private async process(envelope: QueuedCommand): Promise<CommandAck> {
    const state = await this.ensureAuction(envelope.auctionId);
    if (state === null) {
      return this.reject(envelope, "unknown_auction", 0);
    }
    // Idempotency: the same commandId FROM THE SAME ACTOR returns the ORIGINAL
    // ack, never re-executes.
    //
    // The key used to be the commandId alone, which made the cache a shared
    // namespace between every participant and the engine's own timer commands.
    // Scoping it to the actor means a retry still de-duplicates (same client,
    // same id) while one actor's id can neither serve nor suppress another's —
    // and ENGINE_ACTOR's internal ids are unreachable from transport (P0-2).
    const ackKey = ackKeyOf(envelope);
    const cached = state.acks.get(ackKey);
    if (cached !== undefined) {
      return cached;
    }
    if (state.halted !== null && envelope.type !== "RecoverAuction") {
      return this.remember(state, ackKey, this.reject(envelope, "engine_halted", state.version));
    }

    if (state.behind === true) {
      // Catch up before executing, so `seqBefore` below is the log's real end.
      await this.rebuild(state, envelope.auctionId);
      state.behind = false;
    }
    const started = performance.now();
    this.seqBefore.set(envelope.auctionId, state.version);
    const ack = await this.execute(state, envelope);
    // Rebuild + verify + broadcast after every executed command (fail closed).
    await this.rebuild(state, envelope.auctionId);
    this.seqBefore.delete(envelope.auctionId);
    const elapsed = performance.now() - started;
    const stats = state.stats;
    stats.processed += 1;
    stats.totalProcessMs += elapsed;
    stats.lastProcessMs = elapsed;
    stats.maxProcessMs = Math.max(stats.maxProcessMs, elapsed);
    stats.lastCommandAtMs = Date.now();
    if (ack.accepted) {
      stats.accepted += 1;
    } else {
      stats.rejected += 1;
    }
    if (elapsed > SLOW_COMMAND_WARN_MS) {
      // PRR P1-5: the re-fold cost is climbing toward the web tier's 2s budget.
      // Surfaced now, while there is still headroom, so a checkpoint-fold can be
      // scheduled before a bidder ever sees a command time out.
      this.deps.logger.warn(
        {
          auctionId: envelope.auctionId,
          processMs: Math.round(elapsed),
          replayMs: Math.round(stats.lastReplayMs),
          eventCount: stats.eventCount,
        },
        "SLOW COMMAND — engine re-fold approaching the web command budget",
      );
    }
    const finalAck: CommandAck = { ...ack, version: state.version };
    /*
     * ONE LINE PER COMMAND, SO A NIGHT CAN BE RECONSTRUCTED (PRR 2026-09-29).
     *
     * The engine logged a command only when it THREW. A bid that was refused,
     * a gavel that landed, a pause — none of them left a line, so "what did the
     * engine do with my bid at 21:14?" had no answer outside the event table,
     * and the id the browser and the web tier know a command by (`commandId`)
     * appeared nowhere at all. `version` is the sequence of the last event this
     * command produced, which is what joins this line to `auction_events` and
     * to the audit row beside it.
     *
     * The engine's own timer commands are left out. A repeat of `_ClosingSoon`
     * or `_TimerClose` (same lot, same deadline, so the same command id) is
     * answered from the ack cache above and never reaches here; the first of
     * each would still be a line per lot from the engine itself, which is noise
     * that would bury the commands people sent.
     */
    if (envelope.actor !== ENGINE_ACTOR) {
      this.deps.logger.info(
        {
          auctionId: envelope.auctionId,
          commandId: envelope.commandId,
          type: envelope.type,
          actor: envelope.actor,
          accepted: finalAck.accepted,
          ...(finalAck.accepted ? {} : { reason: finalAck.reason }),
          version: finalAck.version,
          processMs: Math.round(elapsed),
          queuedMs:
            envelope.receivedAtMs === undefined
              ? undefined
              : Math.max(0, Math.round(this.now() - envelope.receivedAtMs - elapsed)),
        },
        "command",
      );
    }
    return this.remember(state, ackKey, finalAck);
  }

  private remember(state: AuctionState, ackKey: string, ack: CommandAck): CommandAck {
    state.acks.set(ackKey, ack);
    if (state.acks.size > ACK_CACHE_LIMIT) {
      const oldest = state.acks.keys().next().value;
      if (oldest !== undefined) {
        state.acks.delete(oldest);
      }
    }
    return ack;
  }

  private str(payload: Readonly<Record<string, unknown>>, key: string): string | null {
    const value = payload[key];
    return typeof value === "string" && value !== "" ? value : null;
  }

  private async execute(state: AuctionState, envelope: QueuedCommand): Promise<CommandAck> {
    const { db } = this.deps;
    // A scheduled auction is never evicted, so its cached record can outlive a
    // platform move of its season to another club (platform_move_tournament,
    // migration 0108) and stamp the next event with the OLD org. Re-read it
    // while it is scheduled; that path is the lobby, never the bidding hot
    // path, and the move refuses live and paused auctions outright.
    if (state.record.status === "scheduled") {
      const fresh = await this.loadRecord(state.record.id);
      if (fresh !== null) {
        state.record = fresh;
      }
    }
    const auction = state.record;
    const actor = envelope.actor;
    const accept = (extra: Partial<CommandAck> = {}): CommandAck => ({
      commandId: envelope.commandId,
      accepted: true,
      version: state.version,
      ...extra,
    });
    const rejected = (reason: string): CommandAck => this.reject(envelope, reason, state.version);

    switch (envelope.type) {
      case "ClaimPaddle": {
        const teamId = this.str(envelope.payload, "teamId");
        if (teamId === null) {
          return rejected("invalid_payload");
        }
        const result = await claimPaddle(db, auction, actor, teamId);
        return result.ok ? accept() : rejected(result.reason);
      }
      case "ReleasePaddle": {
        const teamId = this.str(envelope.payload, "teamId");
        if (teamId === null) {
          return rejected("invalid_payload");
        }
        const result = await releasePaddle(db, auction, actor, teamId, envelope.conduct);
        return result.ok ? accept() : rejected(result.reason);
      }
      case "QueueLots": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const result = await queueAllLots(db, auction, actor);
        return accept({ reason: `queued:${String(result.applied)}` });
      }
      case "OpenLot": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const lotId = this.str(envelope.payload, "lotId");
        if (lotId === null) {
          return rejected("invalid_payload");
        }
        const result = await transitionLot(db, auction, lotId, actor, "open");
        return result.ok ? accept() : rejected(result.reason);
      }
      case "PlaceBid": {
        const lotId = this.str(envelope.payload, "lotId");
        const paddleId = this.str(envelope.payload, "paddleId");
        const amountRaw = envelope.payload["amountRaw"];
        if (lotId === null || paddleId === null || typeof amountRaw !== "number") {
          return rejected("invalid_payload");
        }
        // The actor must HOLD the paddle — or run the season: manual mode
        // (doc 41) is an owner bidding on a team's behalf, which takes conduct
        // AND competition.manage. Conduct alone is what an appointed
        // auctioneer holds, and it used to be enough: the one person in the
        // room trusted to be neutral could bid with any team's paddle
        // (go-live gate P0-5).
        const [paddle] = await db
          .select({ personId: paddles.personId })
          .from(paddles)
          .where(and(eq(paddles.id, paddleId), eq(paddles.auctionId, auction.id)))
          .limit(1);
        const holder = paddle?.personId === actor;
        const manualMode = envelope.conduct && envelope.manage === true;
        const recordRefusal = this.refusalBudget(actor, false);
        const result = await placeBid(db, auction, actor, {
          lotId,
          paddleId,
          amountRaw,
          bidderAuthorized: holder || manualMode,
          recordRefusal,
          ...(envelope.receivedAtMs === undefined ? {} : { receivedAtMs: envelope.receivedAtMs }),
        });
        if (!result.ok && recordRefusal && result.code !== "not_found") {
          this.refusalBudget(actor, true);
        }
        if (!result.ok && !recordRefusal) {
          // Past the actor's refusal budget nothing is written to the log, so
          // this line is the only trace (audit 2026-12 review). Ids only.
          this.deps.logger.warn(
            {
              auctionId: auction.id,
              actor,
              lotId,
              amount: amountRaw,
              code: result.code,
              receivedAtMs: envelope.receivedAtMs ?? null,
            },
            "bid refusal not recorded (refusal budget spent)",
          );
        }
        return result.ok
          ? accept({ bidId: result.bidId, amount: result.amount, extended: result.extended })
          : rejected(result.code);
      }
      case "CloseLot":
      case "_TimerClose": {
        if (envelope.type === "CloseLot" && !envelope.conduct) {
          return rejected("not_authorized");
        }
        const lotId = this.str(envelope.payload, "lotId");
        if (lotId === null) {
          return rejected("invalid_payload");
        }
        const result = await closeLot(
          db,
          auction,
          lotId,
          actor,
          envelope.type === "_TimerClose" ? "timer expiry" : "gavel",
        );
        return result.ok ? accept() : rejected(result.reason);
      }
      case "_ClosingSoon": {
        const lotId = this.str(envelope.payload, "lotId");
        if (lotId === null) {
          return rejected("invalid_payload");
        }
        const result = await markLotClosingSoon(db, auction, lotId, actor);
        return result.ok ? accept() : rejected(result.reason);
      }
      case "_OutagePause": {
        // Only the lot the tick saw, still open on the same deadline: anything
        // that ran in between (a gavel, a pause) has already decided it.
        const lotId = this.str(envelope.payload, "lotId");
        const missedEndsAtMs = envelope.payload["endsAtMs"];
        const lot = state.snapshot?.currentLot;
        if (
          state.snapshot?.auctionStatus !== "live" ||
          lot === null ||
          lot === undefined ||
          lot.lotId !== lotId ||
          lot.endsAtMs !== missedEndsAtMs ||
          typeof missedEndsAtMs !== "number"
        ) {
          return rejected("outage_pause_stale");
        }
        const result = await transitionAuction(
          db,
          auction,
          actor,
          "pause",
          "engine outage: the lot's clock ran out while the engine was down",
          false,
          { missedEndsAtMs },
        );
        if (result.ok) {
          this.deps.logger.warn(
            { auctionId: auction.id, lotId, missedEndsAtMs, bootMs: this.bootMs },
            "auction paused: the lot's deadline passed while the engine was down",
          );
        }
        return result.ok ? accept() : rejected(result.reason);
      }
      case "OpenAuction":
      case "PauseAuction":
      case "ResumeAuction":
      case "CompleteAuction":
      case "AbortAuction": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const command = {
          OpenAuction: "open",
          PauseAuction: "pause",
          ResumeAuction: "resume",
          CompleteAuction: "complete",
          AbortAuction: "abort",
        }[envelope.type] as "open" | "pause" | "resume" | "complete" | "abort";
        const reasonText = this.str(envelope.payload, "reason") ?? undefined;
        // DA-06: completing with squads under the minimum refuses unless the
        // conductor says so on the record — the override rides in the payload
        // and its reason lands in the event, where it stays for ever.
        const override = envelope.payload["overrideSquadMinimum"] === true;
        const result = await transitionAuction(db, auction, actor, command, reasonText, override);
        return result.ok ? accept() : rejected(result.reason);
      }
      // Manual conduct (M-IP4-3): withdraw / freeze / requeue — the same
      // machine-decided aggregate steps, now on the command path.
      case "WithdrawLot":
      case "HoldLot":
      case "RequeueLot": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const lotId = this.str(envelope.payload, "lotId");
        if (lotId === null) {
          return rejected("invalid_payload");
        }
        const command = {
          WithdrawLot: "withdraw",
          HoldLot: "hold",
          RequeueLot: "requeue",
        }[envelope.type] as "withdraw" | "hold" | "requeue";
        const reasonText = this.str(envelope.payload, "reason") ?? undefined;
        const result = await transitionLot(db, auction, lotId, actor, command, reasonText);
        return result.ok ? accept() : rejected(result.reason);
      }
      case "IssuePaddle": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const teamId = this.str(envelope.payload, "teamId");
        const personId = this.str(envelope.payload, "personId");
        if (teamId === null || personId === null) {
          return rejected("invalid_payload");
        }
        const result = await issuePaddle(db, auction, actor, teamId, personId);
        return result.ok ? accept() : rejected(result.reason);
      }
      // The owner workflow (M-IP4-3): invitation → acceptance → grant.
      case "RevokeOwnerInvite": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const inviteId = this.str(envelope.payload, "inviteId");
        if (inviteId === null) {
          return rejected("invalid_payload");
        }
        const result = await revokeOwnerInvite(db, auction, actor, inviteId);
        return result.ok ? accept({}) : rejected(result.reason);
      }
      case "InviteOwner": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const teamId = this.str(envelope.payload, "teamId");
        const tokenHash = this.str(envelope.payload, "tokenHash");
        const expiresAtMs = envelope.payload["expiresAtMs"];
        if (teamId === null || tokenHash === null || typeof expiresAtMs !== "number") {
          return rejected("invalid_payload");
        }
        const result = await inviteOwner(db, auction, actor, teamId, tokenHash, expiresAtMs);
        return result.ok
          ? accept({ reason: `invite:${result.inviteId}` })
          : rejected(result.reason);
      }
      case "AcceptOwnerInvite": {
        const inviteId = this.str(envelope.payload, "inviteId");
        if (inviteId === null) {
          return rejected("invalid_payload");
        }
        const result = await acceptOwnerInvite(db, auction, actor, inviteId);
        return result.ok ? accept({ reason: `team:${result.teamId}` }) : rejected(result.reason);
      }
      case "GrantPaddle": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const teamId = this.str(envelope.payload, "teamId");
        const personId = this.str(envelope.payload, "personId");
        if (teamId === null || personId === null) {
          return rejected("invalid_payload");
        }
        const result = await grantPaddle(db, auction, actor, teamId, personId);
        return result.ok ? accept() : rejected(result.reason);
      }
      case "PracticeAddOwner": {
        const teamId = this.str(envelope.payload, "teamId");
        const personId = this.str(envelope.payload, "personId");
        if (teamId === null || personId === null) {
          return rejected("invalid_payload");
        }
        const result = await addOwnerToPractice(db, auction, actor, teamId, personId);
        return result.ok ? accept() : rejected(result.reason);
      }
      // Compensating undo (doc 41): conduct is not enough — the web gate must
      // have resolved auction.override on this actor.
      case "UndoLastAction": {
        if (!envelope.conduct || envelope.override !== true) {
          return rejected("not_authorized");
        }
        const reasonText = this.str(envelope.payload, "reason") ?? undefined;
        const result = await undoLastAction(db, auction, actor, reasonText);
        return result.ok
          ? accept({ reason: `reopened:${result.lotId}@${String(result.compensatesSeq)}` })
          : rejected(result.reason);
      }
      case "RecoverAuction": {
        if (!envelope.conduct) {
          return rejected("not_authorized");
        }
        const recoveryStart = performance.now();
        const report = await recoverAuction(db, auction, actor);
        state.stats.lastRecoveryMs = performance.now() - recoveryStart;
        if (!report.ok) {
          return rejected(`replay_failed:${report.reason ?? ""}`);
        }
        state.halted = null; // healed — the rebuild below re-verifies
        return accept({
          reason: report.healed ? `healed:${String(report.divergences.length)}` : "verified:0",
        });
      }
      default:
        return rejected("unknown_command");
    }
  }

  /**
   * Post-command rebuild: reload the record, re-fold the event log, verify the
   * projections, refresh + broadcast the snapshot. Every integrity failure
   * halts the auction — a lying snapshot is never served.
   */
  private async rebuild(state: AuctionState, auctionId: string): Promise<void> {
    const rebuildStart = performance.now();
    const record = await this.loadRecord(auctionId);
    if (record !== null) {
      state.record = record;
    }
    const replayStart = performance.now();
    const built = await buildLiveSnapshot(this.deps.db, state.record);
    state.stats.lastReplayMs = performance.now() - replayStart;
    if (!built.ok) {
      state.halted = `replay_failed:${built.reason}@${String(built.atSeq)}`;
      this.deps.logger.error({ auctionId, reason: built.reason }, "REPLAY FAILED — auction halted");
      return;
    }
    if (built.divergences.length > 0) {
      state.halted = `projection_mismatch:${built.divergences.join("; ")}`;
      this.deps.logger.error(
        { auctionId, divergences: built.divergences },
        "PROJECTION MISMATCH — auction halted",
      );
      return;
    }
    state.snapshot = built.snapshot;
    state.serialized = built.serialized;
    state.version = built.snapshot.version;
    state.stats.snapshotHash = sha256(built.serialized);
    state.stats.projectionHash = sha256(canonicalJson(built.projection));
    state.stats.eventCount = built.projection.eventCount;
    this.deps.onSnapshot(auctionId, built.serialized, built.snapshot.version);
    // Command completion → broadcast handoff, the diagnostics broadcast latency.
    state.stats.lastBroadcastLatencyMs = performance.now() - rebuildStart;
  }

  /**
   * The watchdog tick: the engine is the timer authority. Expired lots close
   * (sold/unsold by leading bid — doc 41); lots under the extension window
   * flip to closing_soon. Both go through the SAME command queue — the timer
   * never races a bid.
   */
  tick(): void {
    const now = this.now();
    if (this.lastTickMs !== 0) {
      this.tickDriftMs = Math.max(this.tickDriftMs, now - this.lastTickMs);
    }
    this.lastTickMs = now;
    // Housekeeping rides the watchdog rather than a timer of its own; both
    // sweeps throttle themselves, so a 250ms cadence costs nothing.
    this.sweepBuckets(now);
    this.sweepStates(now);
    for (const [auctionId, state] of this.states) {
      if (state.halted !== null || state.snapshot === null) {
        continue;
      }
      if (state.snapshot.auctionStatus !== "live") {
        continue;
      }
      const lot = state.snapshot.currentLot;
      if (lot === null || lot.endsAtMs === null) {
        continue;
      }
      const inherited = state.inheritedLot;
      const missedWhileDown =
        inherited !== undefined &&
        inherited.lotId === lot.lotId &&
        inherited.endsAtMs === lot.endsAtMs &&
        lot.endsAtMs < inherited.loadedAtMs + this.outageGraceMs;
      if (now >= lot.endsAtMs && missedWhileDown) {
        /*
         * THE DEADLINE PASSED WHILE NO ENGINE WAS RUNNING (audit 2026-12
         * ARCH-02, founder decision D1). Closing here sold the player to
         * whoever led before the crash, the instant the engine came back, while
         * every owner who tried to bid during the outage had been refused. So
         * the engine pauses the auction instead and the auctioneer resumes it;
         * the lot then gets a fresh clock (`transitionAuction`, outage).
         *
         * How "while I was down" is told apart from "while I was running": the
         * one fact this process knows for certain is when it loaded the
         * auction (boot rehydration, or a lazy load later). Only the lot that
         * was ALREADY on the clock then (`inheritedLot`, same deadline: a bid
         * since makes it an ordinary running lot) can be paused, and only if
         * its deadline fell before load + a grace (`outageGraceMs`, 10 s):
         * back 300 ms before the deadline is still an outage for the room,
         * whose screens are reconnecting. A lot this process opened is never
         * inherited, so it closes as it always has. The gap between two ticks
         * is NOT used: a busy event loop or a test driving the clock looks the
         * same as a frozen process, and treating every slow tick as an outage
         * would pause healthy nights.
         */
        void this.enqueue({
          commandId: `outage-pause-${lot.lotId}-${String(lot.endsAtMs)}`,
          auctionId,
          type: "_OutagePause",
          actor: ENGINE_ACTOR,
          conduct: true,
          payload: { lotId: lot.lotId, endsAtMs: lot.endsAtMs },
        });
      } else if (now >= lot.endsAtMs) {
        void this.enqueue({
          commandId: `timer-close-${lot.lotId}-${String(lot.endsAtMs)}`,
          auctionId,
          type: "_TimerClose",
          actor: ENGINE_ACTOR,
          conduct: true,
          payload: { lotId: lot.lotId },
        });
      } else if (
        lot.status === "on_block" &&
        lot.endsAtMs - now <= state.record.config.timer.extensionSeconds * 1000
      ) {
        void this.enqueue({
          commandId: `closing-${lot.lotId}-${String(lot.endsAtMs)}`,
          auctionId,
          type: "_ClosingSoon",
          actor: ENGINE_ACTOR,
          conduct: true,
          payload: { lotId: lot.lotId },
        });
      }
    }
  }

  /**
   * Deep verification: rebuild the snapshot twice from the log and compare
   * BYTES — indeterminism is an integrity failure, halted like any other.
   *
   * NOT ON A TIMER, AND NOT SAFE ON ONE (audit PA-1 §6). It was documented as
   * running every 30 seconds and has never had a caller. The two folds below
   * run in parallel and read the database directly, so from a timer they race
   * the command queue: a commit landing between them makes two HONEST folds
   * differ, and this method's response to a difference is to halt the auction.
   * A healthy live night stopped by its own watchdog is a worse outcome than
   * the indeterminism it looks for.
   *
   * To schedule it, route it through the per-auction FIFO queue so it cannot
   * straddle a commit — the same serialization every mutation already gets.
   * Until then this is an on-demand tool, and the per-command
   * rebuild-and-verify in `process` is what guards the live path.
   */
  async deepVerify(auctionId: string): Promise<boolean> {
    const state = this.states.get(auctionId);
    if (state === undefined || state.halted !== null) {
      return false;
    }
    const [first, second] = await Promise.all([
      buildLiveSnapshot(this.deps.db, state.record),
      buildLiveSnapshot(this.deps.db, state.record),
    ]);
    if (!first.ok || !second.ok) {
      state.halted = "replay_failed:deep_verify";
      this.deps.logger.error({ auctionId }, "DEEP VERIFY: replay failed — auction halted");
      return false;
    }
    if (first.serialized !== second.serialized) {
      state.halted = "snapshot_mismatch";
      this.deps.logger.error({ auctionId }, "DEEP VERIFY: snapshot indeterminism — auction halted");
      return false;
    }
    return true;
  }
}
