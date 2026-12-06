import type { AuctionSnapshot } from "@desiauction/core";
import { describe, expect, it } from "vitest";

import {
  VERDICT_HOLD_START,
  advanceVerdictHold,
  expireVerdictHold,
  heldVerdict,
  type VerdictHold,
} from "./verdict-hold";

type Frame = Pick<AuctionSnapshot, "lastOutcome" | "currentLot">;

function outcome(kind: "sold" | "unsold" | "reopened" | "held", atSeq: number) {
  return {
    kind,
    atSeq,
    lotId: `lot-${String(atSeq)}`,
    lotNumber: "L001",
    playerName: "Asha",
    teamName: kind === "sold" ? "Falcons" : null,
    paddleNumber: null,
    amount: kind === "sold" ? 100_000 : null,
  } as unknown as NonNullable<AuctionSnapshot["lastOutcome"]>;
}

const between = (last: ReturnType<typeof outcome> | null): Frame => ({
  lastOutcome: last,
  currentLot: null,
});

const onBlock = (last: ReturnType<typeof outcome> | null): Frame => ({
  lastOutcome: last,
  currentLot: { lotId: "next" } as unknown as AuctionSnapshot["currentLot"],
});

/** Feeds frames through the hook's bookkeeping; returns the final state. */
function feed(frames: readonly (Frame | null)[], start: VerdictHold = VERDICT_HOLD_START) {
  let state = start;
  for (const frame of frames) {
    state = advanceVerdictHold(state, frame);
  }
  return state;
}

describe("the board's held verdict", () => {
  it("shows a fresh sale, then lets it go after its five seconds", () => {
    const sale = between(outcome("sold", 7));
    let state = feed([onBlock(null), sale]);
    expect(heldVerdict(state, sale)?.atSeq).toBe(7);
    state = expireVerdictHold(state, 7);
    expect(heldVerdict(state, sale)).toBeNull();
  });

  it("does not show the verdict already on the record at first connect", () => {
    const sale = between(outcome("sold", 7));
    const state = feed([sale, sale]);
    expect(heldVerdict(state, sale)).toBeNull();
  });

  it("case A: loaded while paused, an old sale is not replayed on Resume", () => {
    // Paused and resumed frames carry the same outcome; only the ceremony key
    // changes (paused → sold-7), which is what the old hook keyed on.
    const old = between(outcome("sold", 7));
    const state = feed([old, old, old]);
    expect(state.held).toBeNull();
    expect(heldVerdict(state, old)).toBeNull();
  });

  it("case B: a pause or recovery inside the five seconds does not replay it", () => {
    const sale = between(outcome("sold", 9));
    let state = feed([onBlock(outcome("sold", 7)), sale]);
    expect(state.held).toBe(9);
    // Pause, then recovery: same outcome, the hold is not restarted.
    const paused = advanceVerdictHold(state, sale);
    expect(paused).toBe(state);
    state = expireVerdictHold(paused, 9);
    // Resume: the frame is a verdict frame again, but its time has run.
    state = advanceVerdictHold(state, sale);
    expect(state.held).toBe(9);
    expect(heldVerdict(state, sale)).toBeNull();
  });

  it("clears at once when the next player opens inside the five seconds", () => {
    const sale = outcome("sold", 9);
    const state = feed([onBlock(null), between(sale), onBlock(sale)]);
    expect(heldVerdict(state, onBlock(sale))).toBeNull();
  });

  it("clears at once on an undo", () => {
    const undone = onBlock(outcome("reopened", 10));
    const state = feed([onBlock(null), between(outcome("sold", 9)), undone]);
    expect(heldVerdict(state, undone)).toBeNull();
  });

  it("holds a pass too, and each new sale gets its own five seconds", () => {
    const pass = between(outcome("unsold", 11));
    let state = feed([onBlock(null), between(outcome("sold", 9))]);
    state = expireVerdictHold(state, 9);
    state = feed([onBlock(outcome("sold", 9)), pass], state);
    expect(heldVerdict(state, pass)?.kind).toBe("unsold");
  });

  it("returns the same state when nothing changes, so render-time adjustment settles", () => {
    const sale = between(outcome("sold", 9));
    const state = feed([onBlock(null), sale]);
    expect(advanceVerdictHold(state, sale)).toBe(state);
    expect(advanceVerdictHold(state, null)).toBe(state);
  });
});
