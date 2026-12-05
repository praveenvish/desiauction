"use client";

import { lotSeed } from "../../../../../lib/player-seed";
import { roleLabeller } from "../../../../../lib/role-label";
import { type AuctionStatus, type CeremonyState } from "@desiauction/core";
import {
  GoldDrift,
  PlayerImage,
  PlayerPortrait,
  SoldStamp,
  TeamShield,
  paintOnFill,
  useTeamBadge,
} from "@desiauction/ui";
import { useEffect, useMemo, useState, type CSSProperties } from "react";

import { OUTCOME_TITLE, outcomeMeta } from "../ceremony-stage";
import { useLiveFeed } from "../live-experience";
import { purseRowKey, teamPurseRows, type TeamIdentity } from "../purse-board";
import { useAuctionSocket } from "../use-auction-socket";
import { useCeremonySound } from "../use-ceremony-sound";
import { BrandLockup } from "../../../../../components/shell/brand";
import { SoundToggle } from "../../../../../components/shell/sound-toggle";
import { CrestImage } from "../../../../../components/team/crest-image";

import type { LotMedia, ResolvedLot } from "../../../../../server/auction/live-summary";
import { useMoney } from "../../../../../components/money-unit";
import { teamInitials } from "../../../../../lib/team-initials";

// The public live board: the lot on the block, standings, headline economy
// tiles and recent sales, ALL derived from the read-only AuctionSnapshot. No
// command sender exists here.
// Squad counts are matched by TEAM NAME, not id: a live sale arrives via the
// snapshot's lastOutcome with only the team's name (no id), so name is the one
// key present for both the server-seeded history and live deltas.

/** Faces shown per franchise card before the rest collapse into "+N". */
const SQUAD_FACES = 6;

/**
 * The board's own status vocabulary, and — new — its own colour per status.
 *
 * `.board-kicker` had a single hard-coded `color: var(--live)`, so "AUCTION
 * PAUSED" printed in the same #3DD68C as "LIVE AUCTION": across a whole
 * 1920x1080 frame the only difference between a running auction and a stopped
 * one was a 9px dot. `"Auction abandoned"` printed in live-green too. The tone
 * rides on `data-status` and board.css branches on it.
 */
const BOARD_KICKER: Record<AuctionStatus, string> = {
  scheduled: "Auction starting soon",
  live: "Live auction",
  paused: "Auction paused",
  completed: "Auction complete",
  reconciled: "Auction settled",
  abandoned: "Auction abandoned",
};

/**
 * The crest monogram: the organizer's short name if they set one, otherwise the
 * initials of the franchise — the same rule the shared purse chip follows.
 *
 * Duplicated rather than imported because `purse-board` does not export it, and
 * the board cannot simply render `TeamChip`: that is a 30px console element, and
 * 30px on a hall projector is a smudge. Everything about this treatment except
 * the SCALE is the shared one.
 */
function crestInitials(team: TeamIdentity | undefined, fallback: string): string {
  return teamInitials(team?.name ?? fallback, team?.shortName);
}

/**
 * A franchise's crest, or its colours when there is no crest to show.
 *
 * The fallback is NOT a spacer: `paintOnFill` picks a label colour from the
 * organizer's own hex (the same contract the purse chip uses), so a club with
 * no uploaded logo still owns its square in the standings grid in its own
 * colour rather than going anonymous on the wall.
 *
 * `onError` matters more here than anywhere else in the product. This screen is
 * projected unattended for three hours; an object the bucket cannot serve would
 * otherwise print a browser's broken-image glyph in front of the whole hall,
 * and the monogram is a better answer than a torn page icon.
 */
function BoardCrest({
  team,
  fallback,
  size = 46,
}: {
  team: TeamIdentity | undefined;
  fallback: string;
  /** The shield's height in px — larger beside the bid and on the verdict. */
  size?: number;
}) {
  const logoUrl = team?.logoUrl ?? null;
  const badge = useTeamBadge();
  if ((logoUrl === null || logoUrl === "") && badge === "shield") {
    // 0111: the season's default team logo, at the board's crest size.
    return (
      <TeamShield
        initials={crestInitials(team, fallback)}
        color={team?.primaryColor ?? null}
        size={size}
      />
    );
  }
  const mark = (
    <span
      className="board-crest board-crest-mark"
      style={paintOnFill(team?.primaryColor)}
      aria-hidden
    >
      {crestInitials(team, fallback)}
    </span>
  );
  if (logoUrl === null || logoUrl === "") {
    return mark;
  }
  // The intrinsic size only reserves a box; the CSS sizes it on the wall.
  return (
    <CrestImage className="board-crest" src={logoUrl} width={size} height={size} fallback={mark} />
  );
}

/**
 * THE VERDICT, HELD (UX-05, founder decision D6). The board used to drop the
 * player the instant the hammer fell — the loudest moment of the night happened
 * on phones, never on the wall. A sale or a pass now holds the full frame for
 * about five seconds: who, for how much, to whom. It is cut short by the next
 * lot opening, and it never replays a verdict that was already on the record
 * when this screen connected (a projector switched on mid-night is not a sale).
 */
const VERDICT_HOLD_MS = 5000;

function useVerdictHold(ceremony: CeremonyState, connected: boolean): boolean {
  // The moment already on screen when the board connected — never replayed.
  const [firstKey, setFirstKey] = useState<string | null>(null);
  if (connected && firstKey === null) {
    setFirstKey(ceremony.key);
  }
  // A verdict whose five seconds have run out.
  const [expiredKey, setExpiredKey] = useState<string | null>(null);
  const key = ceremony.key;
  const isVerdict = ceremony.phase === "sold" || ceremony.phase === "unsold";
  const fresh = firstKey !== null && key !== firstKey;
  useEffect(() => {
    if (!isVerdict || !fresh) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setExpiredKey(key);
    }, VERDICT_HOLD_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [key, isVerdict, fresh]);
  return isVerdict && fresh && key !== expiredKey;
}

export function BoardPanel({
  roles,
  wsUrl,
  resolved,
  auctionName,
  competitionName,
  orgName,
  location,
  watchUrl,
  teamIdentities,
  lotMedia,
  pursePerTeam = null,
  preSignedByTeam = {},
  settledStatus,
}: {
  /** The season's roles, so a football night is not named in cricket. */
  roles: readonly { key: string; label: string }[];
  wsUrl: string;
  resolved: ResolvedLot[];
  auctionName: string;
  competitionName: string;
  /**
   * Who is running this and where. Both were already on `SpectatorView` and the
   * board's page simply dropped them, so a photograph of the projector six
   * months later had nothing on it identifying the event.
   */
  orgName: string | null;
  location: string | null;
  /** Where the room can follow along on their phones. */
  watchUrl: string;
  teamIdentities: TeamIdentity[];
  /**
   * The face and the registration number for every lot, keyed by LOT ID and
   * carried BESIDE the snapshot rather than on it: the engine hashes the
   * snapshot to prove its fold is deterministic, and a media URL signed at read
   * would make two honest engines disagree on the bytes. Photos are
   * consent-gated (DPDP §5), so `photoUrl` is null far more often than not and
   * the branded mark is the normal case, not the error case.
   */
  lotMedia: Record<string, LotMedia>;
  /** The season's published purse (the locked rules), for "purse remaining". */
  pursePerTeam?: number | null;
  /**
   * Players each team signed BEFORE the night (captain, icon, retained), by
   * team id. They never have a lot, so a squad counted from sales alone read
   * "Squad 10" on the wall while every other page said 12.
   */
  preSignedByTeam?: Record<string, number>;
  /**
   * The server's record of the auction's status. A finished night the engine
   * never answered for read "CONNECTING TO THE AUCTION ROOM" over a wall of
   * dashes; /spectate says COMPLETED from the same record (round 4).
   */
  settledStatus?: AuctionStatus | undefined;
}) {
  const money = useMoney();
  const labelOf = useMemo(() => roleLabeller(roles), [roles]);
  // DA-20: the board read `connection !== "open"` and ignored `stale`/`offline`
  // entirely, so six seconds offline left the projector byte-identical to the
  // online frame — pulsing green dot, "LIVE AUCTION", live money, no warning.
  const { snapshot, remainingMs, ceremony, stale, offline } = useAuctionSocket(wsUrl);
  useCeremonySound({ ceremony, remainingMs, lotId: snapshot?.currentLot?.lotId ?? null });
  const feed = useLiveFeed(resolved, snapshot);
  const verdictHeld = useVerdictHold(ceremony, snapshot !== null);

  const soldLots = feed.resolved.filter((entry) => entry.status === "sold");
  const unsoldCount = feed.resolved.filter((entry) => entry.status === "unsold").length;
  // Money the viewer may not see arrives as null (the engine redacts per
  // audience — P1-6). A total over a redacted board would be a wrong number
  // presented confidently, so it sums only what this viewer was actually sent —
  // and when it was sent NOTHING, which is every anonymous watcher of this
  // page, it is never "₹0": the projector once read "TOTAL SPEND ₹0" beside
  // "PLAYERS SOLD 78" and "MOST EXPENSIVE ₹60,000".
  /** Over, and read from the record: no socket, but nothing left to wait for. */
  const overOffline =
    snapshot === null && (settledStatus === "completed" || settledStatus === "reconciled");
  const visibleCommitted =
    snapshot === null
      ? []
      : snapshot.paddles
          .map((paddle) => paddle.committed)
          .filter((value): value is number => value !== null);
  // SEALED IS FOR BIDS, NOT FOR HAMMER PRICES. Every sold price is already
  // on this wall ("Most expensive", "Recent sales") and on the public team
  // page, so a total the engine did not send is still a sum the room can do —
  // and the projector after the night read "Total spend: sealed" beside the
  // prices that make it up. When the committed figures are withheld, add up
  // the sales instead.
  const soldSum = (lotsSold: readonly ResolvedLot[]): number =>
    lotsSold.reduce((sum, entry) => sum + (entry.soldPrice ?? 0), 0);
  const totalSpend =
    snapshot === null
      ? overOffline
        ? soldSum(soldLots)
        : null
      : visibleCommitted.length === 0
        ? soldSum(soldLots)
        : visibleCommitted.reduce((sum, value) => sum + value, 0);
  // Remaining purse is derived only once the night is over: mid-auction it
  // is the owners' live headroom, which the engine seals from this audience
  // (P1-6), and deriving it here would undo that on a projector.
  const finished =
    overOffline ||
    snapshot?.auctionStatus === "completed" ||
    snapshot?.auctionStatus === "reconciled";
  const topBuy = soldLots.reduce<ResolvedLot | null>(
    (best, lot) => ((lot.soldPrice ?? 0) > (best?.soldPrice ?? -1) ? lot : best),
    null,
  );

  // ONE ROW PER TEAM. This grid used to map paddles: on the projector two
  // hundred people watch, a franchise that had handed a paddle back and taken
  // another appeared three times, each card repeating the team's whole purse
  // and its whole squad — the hall read three times the money and three times
  // the players. Released paddles rendered as live purses too.
  /**
   * THE FRANCHISES ARE KNOWN BEFORE THE SOCKET IS.
   *
   * `teamIdentities` is a server prop, so the board has the team list in its
   * first paint and only the NUMBERS have to wait for the snapshot. This used
   * to fall back to `[]`, which meant the standings grid rendered zero cards
   * until the socket answered ~400ms later and then four appeared at once —
   * the largest part of a measured CLS of 0.751 on a screen that is projected
   * in front of a hall.
   *
   * The repair is not a shimmer. A skeleton would reserve the space and say
   * nothing; the real card with its real crest and an em dash where a figure
   * will go reserves the same space AND tells a filling room which franchises
   * are playing tonight. Same pixels, more information.
   *
   * Sorting is by committed spend, which is 0 for every row while connecting —
   * so the tiebreak (name) is what orders them, and the order the room sees
   * first is alphabetical rather than arbitrary.
   */
  const connecting = snapshot === null && !overOffline;
  const teams = connecting
    ? teamIdentities
        .map((team) => ({
          teamId: team.id,
          teamName: team.name,
          team,
          committed: 0,
          purseRemaining: null,
          total: null,
          activePaddles: [],
          leading: false,
          squad: 0,
          bought: 0,
        }))
        .sort((a, b) => a.teamName.localeCompare(b.teamName))
    : snapshot === null
      ? // Finished, from the record: each franchise's squad and spend are the
        // hammer prices already on this page; the purse left follows from them.
        teamIdentities
          .map((team) => {
            const bought = soldLots.filter((lot) => lot.teamName === team.name);
            const committed = soldSum(bought);
            return {
              teamId: team.id,
              teamName: team.name,
              team,
              committed,
              purseRemaining: pursePerTeam === null ? null : Math.max(0, pursePerTeam - committed),
              total: null,
              activePaddles: [] as string[],
              leading: false,
              squad: bought.length + (preSignedByTeam[team.id] ?? 0),
              bought: bought.length,
            };
          })
          .sort((a, b) => b.committed - a.committed || a.teamName.localeCompare(b.teamName))
      : teamPurseRows(snapshot, teamIdentities)
          .map((row) => {
            const bought = soldLots.filter((lot) => lot.teamName === row.teamName);
            const committed = row.committed ?? soldSum(bought);
            return {
              ...row,
              committed,
              purseRemaining:
                row.purseRemaining ??
                (finished && pursePerTeam !== null ? Math.max(0, pursePerTeam - committed) : null),
              // Pre-signed players are on the squad too — see `preSignedByTeam`.
              squad: bought.length + (preSignedByTeam[row.teamId] ?? 0),
              bought: bought.length,
            };
          })
          .sort((a, b) => b.committed - a.committed || a.teamName.localeCompare(b.teamName));

  // A projector is ONE frame, so the board has to spend its height rather than
  // overflow it. When a player is under the hammer the room is watching the
  // block, not the history — so recent sales stand down for the duration of a
  // lot and come back between lots, which is exactly when they are read.
  const recent = [...soldLots].reverse().slice(0, 6);
  // A sale is matched to its franchise by NAME (see the note at the top), so the
  // team's colour is too — it rings the faces of the players it bought.
  const colorOf = (teamName: string | null | undefined): string | undefined =>
    teamIdentities.find((team) => team.name === teamName)?.primaryColor ?? undefined;
  const faceOf = (entry: ResolvedLot) => ({
    name: entry.playerName ?? entry.lotNumber,
    seed: entry.registrationId ?? lotSeed(entry.lotId, lotMedia),
    src: lotMedia[entry.lotId]?.photoUrl ?? null,
  });

  const status = snapshot?.auctionStatus ?? (overOffline ? settledStatus : null);
  const lot = snapshot?.currentLot ?? null;
  // THE FACE ON THE BLOCK. `lotMedia` is keyed by lot id, which is the one key
  // the live socket's `currentLot` and the server-rendered media both carry —
  // the lot NUMBER is a queue position ("L001") and the registration number is
  // the player's own identity, so neither can join the two.
  const face = lot === null ? null : (lotMedia[lot.lotId] ?? null);
  const facePhoto = face?.photoUrl ?? null;
  const faceNumber = face?.number ?? null;
  // The held verdict: only between lots, only for a sale or a pass.
  const lastOutcome = snapshot?.lastOutcome ?? null;
  const verdict =
    verdictHeld &&
    lot === null &&
    lastOutcome !== null &&
    (lastOutcome.kind === "sold" || lastOutcome.kind === "unsold")
      ? lastOutcome
      : null;
  // 7+ franchises: the compact row, two rows deep however many there are (UX-04).
  const compactTeams = teamIdentities.length >= 7;
  const seconds = remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / 1000));
  // The clock is a memory the instant the feed goes quiet — never count down
  // over a snapshot the engine has stopped confirming.
  const showTimer = !stale && status === "live" && lot !== null && seconds !== null;
  // A board projected before the first lot opens: the tiles below are all zero
  // and the frame says nothing about the night. `scheduled` is the honest test —
  // not "no snapshot", which is simply "not connected yet".
  const preAuction = status === "scheduled";
  const identity = [orgName, location, competitionName].filter(
    (part): part is string => part !== null && part !== "",
  );

  // What the room is being told, in one sentence, for anyone who cannot read
  // the wall. /board had NO live region at all.
  const announcement =
    snapshot === null
      ? ""
      : lot !== null
        ? `On the block: ${lot.playerName ?? lot.lotNumber}. ${
            lot.currentBid === null
              ? `Opening at ${money.ledger(lot.nextMinimumBid)}.`
              : `${money.ledger(lot.currentBid.amount)} to ${lot.currentBid.teamName}.`
          }`
        : snapshot.lastOutcome !== null
          ? // Never the raw engine enum: "Amit Verma: held." is not English.
            `${snapshot.lastOutcome.playerName ?? snapshot.lastOutcome.lotNumber} — ${
              OUTCOME_TITLE[snapshot.lastOutcome.kind]
            }${
              snapshot.lastOutcome.amount === null
                ? ""
                : ` at ${money.ledger(snapshot.lastOutcome.amount)}`
            }. ${outcomeMeta(snapshot.lastOutcome)}.`
          : "";

  return (
    // THE PROJECTOR FIT (UX-03). On any landscape screen the board is drawn as
    // one 1920x1080 frame and scaled to the screen (board.css), so a 1366x768
    // projector or a 1280x720 laptop shows the same complete frame as a 1080p
    // wall — clock, leader and standings included — rather than a page that
    // scrolls. On a phone it is a page again.
    <div className="board-fit" data-theme="floodlight">
      <div className="board-frame">
        <div
          className="board"
          data-theme="floodlight"
          data-testid="board"
          data-status={status ?? "connecting"}
          data-stale={stale ? "true" : "false"}
        >
          {/* The projector's one control besides the browser: sound, off by
          default, switched on by whoever set the laptop up. Floated so it
          takes no row of the frame. */}
          <header className="board-head">
            <div className="board-head-main">
              {/* DA-15: this said "Live auction" whatever the auction was doing —
              including on a board projected after the night had finished.
              DA-20: and with NO snapshot at all it still defaulted to "live",
              pulsing dot included, so a board that had never reached the engine
              asserted a live auction to the room. */}
              <p className="board-kicker" data-testid="board-kicker">
                {status === "live" && !stale ? (
                  <i className="board-live-dot" aria-hidden="true" />
                ) : null}
                {status !== null ? BOARD_KICKER[status] : "Connecting to the auction room"}
              </p>
              <h1 className="board-title">{auctionName}</h1>
              {identity.length > 0 ? (
                <p className="board-sub" data-testid="board-identity">
                  {identity.join(" · ")}
                </p>
              ) : null}
            </div>
            <div className="board-head-side">
              {/* THE BRAND, in the corner of the wall — the same lockup as the
              public header, sized for the back of a hall and set in the header's
              quiet column so it never competes with the lot. It shares the row
              with the projector's one control (sound), which used to float over
              this corner on its own. */}
              <div className="board-head-brand">
                <BrandLockup tone="board" strike="sound" />
                <SoundToggle className="board-sound" />
              </div>
              {/* Rendered while connecting too, with em dashes for the counts. It is
            the right-hand half of the header: absent, the title block had the
            whole width and re-flowed when the socket answered. */}
              <div
                className="board-progress"
                data-testid="board-progress"
                data-connecting={connecting}
              >
                {connecting ? (
                  <span className="board-progress-count">
                    &mdash;<span className="board-progress-total">/&mdash;</span>
                  </span>
                ) : snapshot === null ? (
                  <span className="board-progress-count">{feed.resolved.length}</span>
                ) : (
                  <span className="board-progress-count">
                    {snapshot.lotsResolved}
                    <span className="board-progress-total">/{snapshot.lotsTotal}</span>
                  </span>
                )}
                <span className="board-progress-label">players done</span>
                <span className="board-progress-bar" aria-hidden="true">
                  <i
                    style={{
                      width: `${String(
                        snapshot !== null && snapshot.lotsTotal > 0
                          ? Math.round((snapshot.lotsResolved / snapshot.lotsTotal) * 100)
                          : overOffline
                            ? 100
                            : 0,
                      )}%`,
                    }}
                  />
                </span>
              </div>
            </div>
          </header>

          {/* THE STALENESS BANNER. Sized for the back of the room, not a 12px chip
          in a corner: if the numbers behind it are a memory, that is the most
          important fact on the wall. */}
          {stale && snapshot !== null ? (
            <p className="board-stale" role="alert" data-testid="board-stale">
              <span className="board-stale-head">
                {offline ? "This screen is offline" : "Lost the auction room"}
              </span>
              <span className="board-stale-body">
                Everything below is the last we heard — the clock is stopped until we reconnect.
              </span>
            </p>
          ) : null}

          {/* The one sentence the wall is saying, for assistive tech. */}
          <p
            className="board-sr-only"
            role="status"
            aria-live="polite"
            data-testid="board-announce"
          >
            {announcement}
          </p>

          {/* THE LOT ON THE BLOCK. The board never read `snapshot.currentLot` at
          all: opening a lot live produced a frame byte-identical to the one
          taken before it opened, while the OBS overlay next door carried the
          player, the price and the clock. This is the surface the ROOM watches;
          it led with aggregate spend and never named who was being sold. */}
          {lot !== null ? (
            <section className="board-block" aria-label="On the block" data-testid="board-block">
              {/* THE FACE. The room was being asked to bid on a name in a font:
              every rival projector opens a lot with the player's photograph and
              this board had no face on it anywhere.
              The frame is the SAME box whether a photo exists or not — the
              primitive falls back to the branded mark — because a consent-gated
              null is the ORDINARY case here (DPDP §5) and it must not resize a
              projected frame halfway through a bid. */}
              <figure
                className="board-block-face"
                data-testid="board-block-face"
                data-leading={lot.currentBid === null ? undefined : "true"}
                style={
                  lot.currentBid === null
                    ? undefined
                    : { borderColor: colorOf(lot.currentBid.teamName) ?? undefined }
                }
              >
                {/* THE PLAYER CARD at hall size (live-room stage 3): the photo when
                the player consented to one, and otherwise their seeded
                identity — the same gold-foil initials every phone in the room
                is showing — never a silhouette. The frame is the SAME box
                either way, so a consent-gated null cannot resize a projected
                frame halfway through a bid. The leading franchise's colour
                rims it while it leads. */}
                <PlayerPortrait
                  name={lot.playerName ?? "Unnamed"}
                  /* The registration behind the lot — the one seed rule
                 (lib/player-seed) — so the same person wears the same card
                 here, on every roster and on /c. */
                  seed={lotSeed(lot.lotId, lotMedia)}
                  src={facePhoto}
                  decorative
                />
                {/* The REGISTRATION number, not `lot.lotNumber` — that one is the
                queue position and it stays in the kicker. This is the number
                called out in the room and printed on the player's own page. */}
                {faceNumber !== null ? (
                  <figcaption className="board-block-number" data-testid="board-block-number">
                    #{faceNumber}
                  </figcaption>
                ) : null}
              </figure>
              <div className="board-block-body">
                <div className="board-block-who">
                  <p className="board-block-kicker">
                    On the block · {lot.lotNumber}
                    {lot.extensions > 0 ? ` · extended ×${String(lot.extensions)}` : ""}
                  </p>
                  <h2 className="board-block-name" data-testid="board-block-name">
                    {lot.playerName ?? "Unnamed"}
                  </h2>
                  {/* The shared formatter decides role labels ("All-rounder"). */}
                  <p className="board-block-meta">
                    {labelOf(lot.role)} · base {money.ledger(lot.basePrice)}
                  </p>
                </div>
                <div className="board-block-row">
                  <div className="board-block-money">
                    <span className="board-block-label">
                      {lot.currentBid !== null ? "Current bid" : "Opening at"}
                    </span>
                    <span className="board-block-amount" data-testid="board-block-amount">
                      {money.ledger(lot.currentBid?.amount ?? lot.nextMinimumBid)}
                    </span>
                    <span className="board-block-leader" data-testid="board-block-leader">
                      {lot.currentBid !== null ? (
                        <>
                          <BoardCrest
                            team={teamIdentities.find(
                              (team) => team.name === lot.currentBid?.teamName,
                            )}
                            fallback={lot.currentBid.teamName}
                            size={64}
                          />
                          <span className="board-block-leader-name">{lot.currentBid.teamName}</span>
                        </>
                      ) : (
                        "No bids yet"
                      )}
                    </span>
                  </div>
                  <div className="board-block-clock">
                    {showTimer ? (
                      <>
                        <span
                          className="board-block-seconds"
                          data-hot={seconds <= 15}
                          data-testid="board-block-timer"
                        >
                          {seconds}
                        </span>
                        <span className="board-block-label">seconds</span>
                      </>
                    ) : (
                      <span className="board-block-stopped" data-testid="board-block-stopped">
                        {status === "paused" ? "Clock stopped" : stale ? "Clock stopped" : "—"}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* THE 6PM BOARD. Before the first lot this was ₹0 / 0 / 0 / — over 40%
          empty frame: a projector in a filling hall telling the room nothing
          about the evening it was there for. */}
          {preAuction ? (
            <section
              className="board-doors"
              aria-label="Before the auction"
              data-testid="board-doors"
            >
              <p className="board-doors-lede">
                {snapshot !== null && snapshot.lotsTotal > 0
                  ? `${String(snapshot.lotsTotal)} ${
                      snapshot.lotsTotal === 1 ? "player goes" : "players go"
                    } under the hammer tonight.`
                  : "The auction is about to begin."}
              </p>
              <dl className="board-doors-facts">
                <div>
                  <dt>Players</dt>
                  <dd>{snapshot?.lotsTotal ?? 0}</dd>
                </div>
                <div>
                  <dt>Franchises</dt>
                  <dd>{teamIdentities.length}</dd>
                </div>
                <div>
                  <dt>Paddles claimed</dt>
                  <dd>{snapshot?.paddles.filter((paddle) => !paddle.released).length ?? 0}</dd>
                </div>
              </dl>
              <p className="board-doors-watch">
                <span className="board-doors-watch-label">Follow every lot on your phone</span>
                <span className="board-doors-watch-url">{watchUrl}</span>
              </p>
            </section>
          ) : (
            <section className="board-tiles" aria-label="Auction headlines">
              <div className="board-tile">
                <span className="board-tile-label">Total spend</span>
                <span
                  className={
                    totalSpend === null ? "board-tile-value board-tile-muted" : "board-tile-value"
                  }
                >
                  {totalSpend === null ? "—" : <TileMoney text={money.ledger(totalSpend)} />}
                </span>
              </div>
              <div className="board-tile">
                <span className="board-tile-label">Players sold</span>
                <span className="board-tile-value">{soldLots.length}</span>
              </div>
              <div className="board-tile">
                {/* "Passed", the public word (content/help.ts): "unsold" reads as
                a verdict on the player, on a wall the player may be watching. */}
                <span className="board-tile-label">Passed</span>
                <span className="board-tile-value">{unsoldCount}</span>
              </div>
              <div className="board-tile">
                <span className="board-tile-label">Most expensive</span>
                {topBuy !== null && topBuy.soldPrice !== null ? (
                  <span className="board-tile-topbuy" data-testid="board-top-buy">
                    {/* The night's headline is a PERSON: the face beside the price. */}
                    <span className="board-tile-face">
                      <PlayerImage
                        {...faceOf(topBuy)}
                        size="xl"
                        shape="round"
                        teamColor={colorOf(topBuy.teamName)}
                        ring
                        fluid
                        decorative
                      />
                    </span>
                    <span className="board-tile-value board-tile-top">
                      <span>
                        <TileMoney text={money.ledger(topBuy.soldPrice)} />
                      </span>
                      <span className="board-tile-note">
                        {topBuy.playerName ?? topBuy.lotNumber}
                        {topBuy.teamName !== null ? ` · ${topBuy.teamName}` : ""}
                      </span>
                    </span>
                  </span>
                ) : (
                  <span className="board-tile-value board-tile-muted">—</span>
                )}
              </div>
            </section>
          )}

          <section className="board-standings" aria-label="Team standings">
            <h2 className="board-section-title">Team standings</h2>
            <div
              className="board-team-grid"
              data-density={compactTeams ? "compact" : undefined}
              style={
                compactTeams
                  ? ({
                      "--board-cols": String(Math.min(8, Math.ceil(teamIdentities.length / 2))),
                    } as CSSProperties)
                  : undefined
              }
            >
              {teams.map((team) => (
                <article
                  key={team.teamId}
                  className="board-team"
                  data-testid={`board-team-${purseRowKey(team)}`}
                >
                  {/* CREST FIRST, PADDLE LAST. A franchise is recognised across a
                  hall by its colours long before anyone reads its name, and the
                  paddle number is an administrative label — it was holding the
                  left anchor, which is the position the eye lands on. */}
                  <div className="board-team-top">
                    <BoardCrest
                      team={team.team}
                      fallback={team.teamName}
                      size={compactTeams ? 34 : 46}
                    />
                    <h3 className="board-team-name">{team.teamName}</h3>
                    {/* A finished night holds no paddles: the pill said "—" on every
                    card. It stays while connecting, where it reserves space. */}
                    {connecting || team.activePaddles.length > 0 ? (
                      <span className="board-paddle">
                        {team.activePaddles.length > 0 ? team.activePaddles.join(" · ") : "—"}
                      </span>
                    ) : null}
                  </div>
                  <div className="board-team-mid">
                    <div className="board-team-purse">
                      <span className="board-purse-value">
                        {/* "sealed" means the engine withheld this team's money from
                      this viewer. Before the socket answers, nothing has been
                      withheld — it simply is not known yet, and saying "sealed"
                      there would state a permission fact that is not true. */}
                        {connecting || (overOffline && team.purseRemaining === null)
                          ? "—"
                          : team.purseRemaining === null
                            ? "sealed"
                            : money.ledger(team.purseRemaining)}
                      </span>
                      {/* The compact row says it on the same line as the figure. */}
                      <span className="board-purse-label">
                        {compactTeams ? "purse left" : "purse remaining"}
                      </span>
                    </div>
                    {/* THE SQUAD, BY FACE. Who each franchise has bought tonight, as
                  a row of faces ringed in its colours — the part of the
                  standings a room actually talks about. It shares the purse's
                  row, so it costs the one-frame projector no height. */}
                    {!connecting && team.bought > 0 ? (
                      <ul className="board-team-faces" aria-label={`${team.teamName} squad`}>
                        {soldLots
                          .filter((entry) => entry.teamName === team.teamName)
                          .slice(0, SQUAD_FACES)
                          .map((entry) => (
                            <li key={entry.lotId}>
                              <PlayerImage
                                {...faceOf(entry)}
                                size="md"
                                shape="round"
                                teamColor={team.team?.primaryColor ?? undefined}
                                ring
                                fluid
                              />
                            </li>
                          ))}
                        {team.bought > SQUAD_FACES ? (
                          <li className="board-team-faces-more">+{team.bought - SQUAD_FACES}</li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                  <dl className="board-team-stats">
                    <div>
                      <dt>Spent</dt>
                      <dd>
                        {/* Never sealed now: when the engine withholds it, it is the
                        sum of this team's hammer prices (see `soldSum`). */}
                        {connecting ? "—" : money.ledger(team.committed)}
                      </dd>
                    </div>
                    <div>
                      <dt>Squad</dt>
                      <dd>{connecting ? "—" : team.squad}</dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
          </section>

          {verdict !== null ? (
            // The live region above already announces the outcome in words, so
            // the frame itself is presentation only.
            <section
              className="board-verdict"
              data-testid="board-verdict"
              data-tone={verdict.kind}
              aria-hidden="true"
            >
              {verdict.kind === "sold" ? <GoldDrift className="board-verdict-drift" /> : null}
              <figure className="board-verdict-face">
                <PlayerPortrait
                  name={verdict.playerName ?? "Unnamed"}
                  seed={lotSeed(verdict.lotId, lotMedia)}
                  src={lotMedia[verdict.lotId]?.photoUrl ?? null}
                  decorative
                />
              </figure>
              <div className="board-verdict-body">
                <SoldStamp
                  tone={verdict.kind === "sold" ? "sold" : "unsold"}
                  // CONT-07: "PASSED", never "UNSOLD", on the hall screen.
                  label={OUTCOME_TITLE[verdict.kind]}
                  size="stage"
                  className="board-verdict-stamp"
                />
                <p className="board-verdict-name">{verdict.playerName ?? verdict.lotNumber}</p>
                {verdict.kind === "sold" && verdict.amount !== null ? (
                  <p className="board-verdict-price">{money.ledger(verdict.amount)}</p>
                ) : null}
                <p className="board-verdict-team">
                  {verdict.kind === "sold" && verdict.teamName !== null ? (
                    <>
                      <BoardCrest
                        team={teamIdentities.find((team) => team.name === verdict.teamName)}
                        fallback={verdict.teamName}
                        size={88}
                      />
                      {verdict.teamName}
                    </>
                  ) : (
                    outcomeMeta(verdict)
                  )}
                </p>
              </div>
            </section>
          ) : null}

          {recent.length > 0 && lot === null ? (
            <section className="board-recent" aria-label="Recent sales">
              <h2 className="board-section-title">Recent sales</h2>
              <ul className="board-recent-list">
                {recent.map((lotRow) => (
                  <li key={lotRow.lotId}>
                    <span className="board-recent-who">
                      <span className="board-recent-face">
                        <PlayerImage
                          {...faceOf(lotRow)}
                          size="lg"
                          shape="round"
                          teamColor={colorOf(lotRow.teamName)}
                          ring
                          fluid
                          decorative
                        />
                      </span>
                      <span className="board-recent-name">
                        {lotRow.playerName ?? lotRow.lotNumber}
                      </span>
                    </span>
                    <span className="board-recent-team">
                      {/* The buyer in its own colours, not grey text. */}
                      <i
                        className="board-recent-swatch"
                        style={paintOnFill(colorOf(lotRow.teamName))}
                        aria-hidden="true"
                      />
                      {lotRow.teamName ?? "—"}
                    </span>
                    <span className="board-recent-price">
                      {lotRow.soldPrice !== null ? money.ledger(lotRow.soldPrice) : "—"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * A headline figure whose unit never wraps alone: "1,74,500 pts" at 64px
 * broke to a second line holding just "pts", doubling the tile. The unit is
 * set as a small suffix; a rupee figure (prefix symbol) passes through.
 */
function TileMoney({ text }: { text: string }) {
  const match = /^(.*?)\s?(pts)$/.exec(text);
  if (match === null) {
    return <>{text}</>;
  }
  return (
    <>
      {match[1]}
      <small className="board-tile-unit">{match[2]}</small>
    </>
  );
}
