"use client";

import type { AuctionSnapshot } from "@desiauction/core";
import { Badge, PlayerImage } from "@desiauction/ui";

import { SoundToggle } from "../../../../components/shell/sound-toggle";
import { lotSeed } from "../../../../lib/player-seed";
import type { LotMedia } from "../../../../server/auction/live-summary";

import type { ConnectionState } from "./use-auction-socket";
import { useMoney } from "../../../../components/money-unit";

// The live status ribbon (M-IP4-3): the persistent operational strip every
// auction surface wears. Pure presentation of the broadcast snapshot plus the
// local connection state — sticky, never blocking interaction. The engine
// health slot is OPTIONAL and only ever fed on conduct surfaces (spectators
// never receive engine internals).

const AUCTION_TONE = {
  scheduled: "neutral",
  live: "success",
  paused: "warning",
  completed: "success",
  reconciled: "success",
  abandoned: "danger",
} as const;

export interface RibbonHealth {
  label: string;
  tone: "success" | "warning" | "danger";
}

/**
 * The transport state in the room's words, not the socket's.
 *
 * `open` is a WebSocket readyState spelled out to a guest who has no socket.
 * Worse, it rendered as a SECOND GREEN BADGE beside the auction's own `live`,
 * so one ribbon carried two green words that meant different things.
 *
 * Both halves of that are fixed here. The label says which live it means — the
 * feed, not the auction — and when the feed is healthy the badge steps down to
 * neutral so exactly one green badge is left on the strip: the auction's own
 * state, which is the one a guest came to read. A pulsing green dot carries the
 * "we are connected" reassurance without competing for the same colour.
 * Trouble, by contrast, is loud: amber, and named.
 */
function connectionLabel(connection: ConnectionState, offline: boolean): string {
  if (offline) {
    return "Offline";
  }
  return connection === "open"
    ? "Live feed"
    : connection === "connecting"
      ? "Connecting…"
      : "Reconnecting…";
}

/**
 * A separator that exists ONLY for the ear. The ribbon read out as
 * "livedemo premier league auctionlive feedv58": adjacent inline elements have
 * no whitespace between them in the accessibility tree, so every cell ran into
 * the next. A period and a space give the reader a sentence boundary; the
 * comma-width span is invisible on screen (zero size, no layout).
 */
function RibbonGap() {
  return <span className="auction-sr-only">. </span>;
}

export function StatusRibbon({
  snapshot,
  connection,
  remainingMs,
  health,
  /**
   * `shell` is the same ribbon promoted into the Live shell's header strip
   * (PX: the spectator page has no <h1> of its own — this IS the identity bar),
   * so it drops the card treatment and its own sticky positioning.
   */
  variant = "page",
  /**
   * `public` is a surface with guests on it: the engine's snapshot version is
   * operator diagnostics and stays a tooltip there rather than "v47" in the
   * chrome of the product's most-shared screen.
   */
  audience = "operator",
  /** The device itself has no network — a stronger statement than "reconnecting". */
  offline = false,
  /** Faces keyed by lot id (`lotMediaOf`) — the lot cell shows who is on the block. */
  lotMedia = {},
  /**
   * The server's record of the auction's status, for before (or without) a
   * snapshot. /spectate staged "AUCTION COMPLETE" from it while this strip
   * said "RECONNECTING…" beside it (round 2): a finished night states no
   * socket state, whether or not the socket ever answered.
   */
  settledStatus,
  room = false,
  viewer,
}: {
  snapshot: AuctionSnapshot | null;
  connection: ConnectionState;
  remainingMs: number | null;
  health?: RibbonHealth | undefined;
  variant?: "page" | "shell";
  audience?: "operator" | "public";
  offline?: boolean;
  lotMedia?: Readonly<Record<string, LotMedia>>;
  settledStatus?: AuctionSnapshot["auctionStatus"] | undefined;
  /**
   * The owner's room (live-room stage 1). The strip gains where the night is
   * ("Lot 4 of 37") and whose paddle this is, and on a phone it folds to ONE
   * line — the lot, the bid and the clock are on the player card right under
   * it, so the strip keeps them for the ear (its live region) and not the eye.
   */
  room?: boolean;
  /**
   * Who this room is for, named in the strip: the paddle an owner bids with,
   * or a role ("Conducting") on a surface that holds no paddle.
   */
  viewer?: { teamName: string; paddleNumber: string } | { label: string } | undefined;
}) {
  const money = useMoney();
  const lot = snapshot?.currentLot ?? null;
  const seconds = remainingMs === null ? null : Math.ceil(remainingMs / 1000);
  const version = snapshot?.version ?? 0;
  const live = connection === "open" && !offline;
  const status = snapshot?.auctionStatus ?? settledStatus ?? null;
  const over =
    status === "completed" || status === "reconciled" || status === "abandoned" ? status : null;
  const finished = over !== null;
  // Which lot of the night: the one on the block is the next after those
  // resolved; between lots the strip counts what is done.
  const progress =
    !room || snapshot === null || snapshot.lotsTotal === 0
      ? null
      : lot !== null
        ? `Player ${String(Math.min(snapshot.lotsResolved + 1, snapshot.lotsTotal))} of ${String(snapshot.lotsTotal)}`
        : `${String(snapshot.lotsResolved)} of ${String(snapshot.lotsTotal)} done`;
  return (
    // `role="status"` makes the whole strip a polite live region, which is what
    // a spectator needs — the lot, the leading bid and the transport state are
    // exactly the changes worth hearing. The COUNTDOWN is the one child excluded
    // (aria-hidden below): it changes every second, and a region that
    // re-announces itself every second announces nothing else ever again.
    // `aria-atomic` because a strip read a cell at a time is not a sentence:
    // the region announced "livedemo premier league auctionlive feedv58" — six
    // facts run together with no separator and no boundary. Atomic re-reads the
    // whole strip as one utterance, and the separators below give it the pauses
    // a screen reader needs to make words out of it.
    <div
      className={`status-ribbon${variant === "shell" ? " status-ribbon--shell" : ""}${room ? " status-ribbon--room" : ""}`}
      data-testid="status-ribbon"
      role="status"
      aria-atomic="true"
    >
      <span className="ribbon-cell ribbon-auction">
        {snapshot !== null ? (
          <>
            <Badge tone={AUCTION_TONE[snapshot.auctionStatus]} data-testid="ribbon-status">
              {snapshot.auctionStatus}
            </Badge>
            <RibbonGap />
            <span className="ribbon-name">{snapshot.auctionName}</span>
          </>
        ) : (
          // Before the first snapshot the feed badge on the right already says
          // "Connecting…"/"Reconnecting…"; this cell said "Connecting…" too, so
          // the strip read one state twice. It names the place instead.
          <>
            {over !== null ? (
              <>
                <Badge tone={AUCTION_TONE[over]} data-testid="ribbon-status">
                  {over}
                </Badge>
                <RibbonGap />
              </>
            ) : null}
            <span className="ribbon-name">Auction room</span>
          </>
        )}
      </span>
      {progress !== null ? (
        <span className="ribbon-cell ribbon-progress" data-testid="ribbon-progress">
          <RibbonGap />
          {progress}
        </span>
      ) : null}
      {lot !== null ? (
        <span className="ribbon-cell" data-testid="ribbon-lot">
          <RibbonGap />
          <strong>{lot.lotNumber}</strong>
          <RibbonGap />
          <PlayerImage
            name={lot.playerName ?? "Unnamed"}
            seed={lotSeed(lot.lotId, lotMedia)}
            src={lotMedia[lot.lotId]?.photoUrl}
            size="xs"
            shape="round"
            decorative
          />
          <span>{lot.playerName ?? "Unnamed"}</span>
        </span>
      ) : null}
      {lot?.currentBid != null ? (
        <span className="ribbon-cell" data-testid="ribbon-bid">
          <RibbonGap />
          <strong>{money.ledger(lot.currentBid.amount)}</strong>
          <RibbonGap />
          <span>{lot.currentBid.teamName}</span>
        </span>
      ) : null}
      {seconds !== null ? (
        <span
          className={`ribbon-cell ribbon-timer${seconds <= 15 ? " ribbon-timer-hot" : ""}`}
          data-testid="ribbon-timer"
          // Out of the live region: see the note on the container. The same
          // number is on the countdown ring, which is not in a live region and
          // so can be read on demand instead of shouted once a second.
          aria-hidden="true"
        >
          {seconds}s{lot !== null && lot.extensions > 0 ? ` · +${String(lot.extensions)}` : ""}
        </span>
      ) : null}
      {snapshot !== null && snapshot.recoveries > 0 ? (
        <span className="ribbon-cell" data-testid="ribbon-recoveries" title="Engine recoveries">
          ⟲ {snapshot.recoveries}
        </span>
      ) : null}
      <span className="ribbon-cell ribbon-right">
        <RibbonGap />
        {health !== undefined ? (
          <Badge tone={health.tone} data-testid="ribbon-health">
            {health.label}
          </Badge>
        ) : null}
        {/* A finished auction has no feed to be live on: the green "LIVE FEED"
            pill sat beside "completed" on every share of a finished night. The
            socket still answers (late joiners fold the history from it); the
            chrome just stops advertising it. */}
        {finished ? null : (
          <Badge
            tone={live ? "neutral" : "warning"}
            data-testid="ribbon-network"
            data-feed={live ? "live" : "down"}
          >
            {live ? <span className="ribbon-network-dot" aria-hidden /> : null}
            {connectionLabel(connection, offline)}
          </Badge>
        )}
        {/* Only the team name gives way on a narrow strip: the paddle number is
            how the owner checks which paddle they hold, so it never ellipsises.
            The cell is positioned so its ear-only gap stays inside it: unclipped,
            that span sat where the untruncated name would end and widened the
            whole page, pushing the pinned Bid button off a 360px phone (UX-01). */}
        {viewer !== undefined ? (
          <span className="ribbon-viewer" data-testid="ribbon-viewer">
            {"label" in viewer ? (
              <span className="ribbon-viewer-team">{viewer.label}</span>
            ) : (
              <>
                <span className="ribbon-viewer-team">{viewer.teamName}</span>
                <span className="ribbon-viewer-paddle">{` · ${viewer.paddleNumber}`}</span>
              </>
            )}
            <RibbonGap />
          </span>
        ) : null}
        {/* Sound is a room feature and this strip is the room's one piece of
            chrome, so the switch lives here on every live surface. Off by
            default; the click that turns it on is what unlocks the browser. */}
        {variant === "shell" ? <SoundToggle className="ribbon-sound shell-icon-button" /> : null}
        {/* The version is the operator's convergence check across surfaces. It
            stays machine-readable everywhere (`data-version`) and stays out of
            a guest's chrome. */}
        <span
          className="ribbon-version"
          data-testid="ribbon-version"
          data-version={String(version)}
          title={`Snapshot v${String(version)}`}
        >
          {/* No snapshot, no version: a finished room read from the record
              printed "v0" beside COMPLETED. */}
          {audience === "operator" && snapshot !== null ? `v${String(version)}` : null}
        </span>
      </span>
    </div>
  );
}
