import type { AuctionSnapshot } from "@desiauction/core";

/**
 * THE VERDICT, HELD (UX-05, founder decision D6) — the bookkeeping, kept pure
 * so it can be tested without a clock or a socket.
 *
 * A sale or a pass holds the board's full frame for about five seconds. The
 * hold is keyed on the outcome's SEQUENCE NUMBER (`lastOutcome.atSeq`), never
 * on the ceremony key: the key changes on a pause, a resume or an engine
 * recovery while the outcome stays the same, and keying on it replayed an old
 * sale as if the hammer had just fallen (audit B review).
 *
 *  - `baseline`: the seq already on the record when the board first heard from
 *    the room. That verdict is never shown — a projector switched on mid-night
 *    (or during a pause) is not a sale.
 *  - `held`: the seq whose five seconds have started. Set once per seq; a
 *    phase change does not restart or cancel it.
 *  - `expired`: the seq whose five seconds have run out.
 */
export interface VerdictHold {
  /** `undefined` until the first snapshot; `null` when that snapshot had no outcome. */
  baseline: number | null | undefined;
  held: number | null;
  expired: number | null;
}

export const VERDICT_HOLD_START: VerdictHold = {
  baseline: undefined,
  held: null,
  expired: null,
};

type Frame = Pick<AuctionSnapshot, "lastOutcome" | "currentLot">;
type Outcome = NonNullable<AuctionSnapshot["lastOutcome"]>;

/** A sale or a pass, between lots: the only frame a verdict may take. */
function verdictOf(snapshot: Frame): Outcome | null {
  const outcome = snapshot.lastOutcome;
  return snapshot.currentLot === null &&
    outcome !== null &&
    (outcome.kind === "sold" || outcome.kind === "unsold")
    ? outcome
    : null;
}

/**
 * The next bookkeeping state for a snapshot, or `prev` itself when nothing
 * changes — the identity lets the hook adjust state during render.
 */
export function advanceVerdictHold(prev: VerdictHold, snapshot: Frame | null): VerdictHold {
  if (snapshot === null) {
    return prev;
  }
  if (prev.baseline === undefined) {
    return { ...prev, baseline: snapshot.lastOutcome?.atSeq ?? null };
  }
  const outcome = verdictOf(snapshot);
  if (outcome === null) {
    return prev;
  }
  const seq = outcome.atSeq;
  const newer = prev.baseline === null || seq > prev.baseline;
  const started = prev.held !== null && seq <= prev.held;
  return newer && !started ? { ...prev, held: seq } : prev;
}

/** The hold after the five seconds of `seq` ran out. */
export function expireVerdictHold(prev: VerdictHold, seq: number): VerdictHold {
  return prev.expired === seq ? prev : { ...prev, expired: seq };
}

/** The outcome to hold on the frame right now, or null. */
export function heldVerdict(state: VerdictHold, snapshot: Frame | null): Outcome | null {
  if (snapshot === null) {
    return null;
  }
  const outcome = verdictOf(snapshot);
  return outcome !== null && outcome.atSeq === state.held && state.expired !== state.held
    ? outcome
    : null;
}
