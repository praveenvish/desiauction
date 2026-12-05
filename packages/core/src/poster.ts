/**
 * THE POSTER MODEL — the artifact people actually share.
 *
 * Distinct from `share-card.ts`, and deliberately so. A share card is a LINK
 * PREVIEW: 1200x630, landscape, rendered by a crawler when somebody pastes a
 * URL into a chat. A poster is a FILE an organizer downloads and posts —
 * square for a feed, portrait for a Status — and it exists because the hour
 * after the gavel falls is the one hour when every owner and every player
 * WANTS to broadcast. That is the platform's cheapest distribution, and it only
 * works if the artifact is good enough that nobody crops the footer off.
 *
 * Pure and deterministic, like every model in this package: no IO, no JSX, no
 * colour. It turns a sale into truncated, formatted, honest text and leaves the
 * pixels to the rasterizer boundary — where the palette has to be literal hex
 * anyway, because Satori cannot resolve a CSS variable.
 */

import { initialsOf, teamInitialsOf } from "./initials";
import { formatAmount, paise, type MoneyUnit } from "./money";
import { roleLabel } from "./player-profile";

/**
 * A theme is a DESIGN: a layout family plus a palette.
 *
 * Three families, because the founder asked for variety that reads as three
 * different posters rather than one poster in four colours:
 *
 * - `floodlight` / `gold` / `arena` / `ink` — the CLASSIC family: the product's
 *   own card, a wash of light over a dark (or, for `ink`, paper) ground.
 * - `matchday` — the team's own colour IS the poster. Loud, made for the group.
 * - `minimal` — light editorial: paper, one hairline of team colour, air.
 *
 * Every family draws every poster kind, and the team colour drives the accents
 * in all of them, so the choice is mood, never "which one works for squads".
 */
/*
 * - `stadium` — the team on a lit stage: its shirt (name and number on the
 *   back) when there is no photo, a gold-metal price, a rubber stamp. Every
 *   team in its own colour, so ten squads posted together are ten franchises.
 *   Made for a Status (founder, 2026-10-07).
 */
export const POSTER_THEMES = [
  "stadium",
  "broadcast",
  "scorecard",
  "floodlight",
  "matchday",
  "minimal",
  "gold",
  "arena",
  "ink",
] as const;
export type PosterTheme = (typeof POSTER_THEMES)[number];

export function isPosterTheme(value: string): value is PosterTheme {
  return (POSTER_THEMES as readonly string[]).includes(value);
}

/**
 * Square for a feed, 4:5 portrait for an Instagram/Facebook post (the tallest
 * shape a feed shows uncropped), and 9:16 for a Status/Story. All 1080 wide
 * because that is what every Indian phone uploads without re-compressing to
 * mush — and none is the 1200x630 the link-preview cards use, which is the wrong
 * shape for the places these are actually posted.
 */
export const POSTER_SIZES = {
  square: { width: 1080, height: 1080 },
  portrait: { width: 1080, height: 1350 },
  story: { width: 1080, height: 1920 },
} as const;
export type PosterSize = keyof typeof POSTER_SIZES;

export function isPosterSize(value: string): value is PosterSize {
  return value === "square" || value === "portrait" || value === "story";
}

/**
 * WHAT A POSTER IS OF.
 *
 * `player` and `team` are the two the studio always had. `reveal` is the same
 * squad announced rather than accounted for ("Meet the squad" — faces, no
 * money). `top` and `season` read the whole auction, which is why they are
 * organizer-only upstream: a rival owner may not publish another team's prices.
 */
export const POSTER_KINDS = ["player", "team", "reveal", "top", "season", "result"] as const;
export type PosterKind = (typeof POSTER_KINDS)[number];

export function isPosterKind(value: string): value is PosterKind {
  return (POSTER_KINDS as readonly string[]).includes(value);
}

/**
 * The shapes each kind is drawn in. Every squad in the season on a 1080 square
 * is a contact sheet of thumbnails nobody can read, so `season` is tall-only.
 */
export const POSTER_KIND_SIZES: Record<PosterKind, readonly PosterSize[]> = {
  player: ["square", "portrait", "story"],
  team: ["square", "portrait", "story"],
  reveal: ["square", "portrait", "story"],
  top: ["square", "portrait", "story"],
  season: ["portrait", "story"],
  result: ["square", "portrait", "story"],
};

export interface ResultPosterInput {
  competitionName: string;
  competitionLogoUrl: string | null;
  fixtureNumber: string;
  headline: string;
  margin: string;
  trustLabel: string;
  teams: readonly { name: string; score: string; color: string | null }[];
  playerOfMatch: {
    name: string;
    photoUrl: string | null;
    figures: string;
    shots: readonly { angle: number; runs: number }[];
  } | null;
}

export interface ResultPoster {
  competitionName: string;
  competitionLogoUrl: string | null;
  fixtureLabel: string;
  headline: string;
  margin: string;
  trustLabel: string;
  teams: { name: string; score: string; color: string | null }[];
  playerOfMatch: {
    name: string;
    monogram: string;
    photoUrl: string | null;
    figures: string;
    shots: { angle: number; runs: number }[];
  } | null;
}

/** Sanitized identities and consent-gated images are supplied by the export gate. */
export function buildResultPoster(input: ResultPosterInput): ResultPoster {
  return {
    competitionName: clamp(input.competitionName, 48),
    competitionLogoUrl: input.competitionLogoUrl,
    fixtureLabel: `MATCH ${clamp(input.fixtureNumber.replace(/^match\s+/i, ""), 16)}`,
    headline: clamp(input.headline, 64),
    margin: clamp(input.margin, 96),
    trustLabel: clamp(input.trustLabel, 48),
    teams: input.teams.map((team) => ({
      name: clamp(team.name, 32),
      score: clamp(team.score, 32),
      color: normalizeHexColor(team.color),
    })),
    playerOfMatch: input.playerOfMatch
      ? {
          name: clamp(input.playerOfMatch.name, 32),
          monogram: monogramOf(input.playerOfMatch.name),
          photoUrl: input.playerOfMatch.photoUrl,
          figures: clamp(input.playerOfMatch.figures, 96),
          shots: input.playerOfMatch.shots
            .filter(
              (shot) => Number.isFinite(shot.angle) && Number.isFinite(shot.runs) && shot.runs > 0,
            )
            .map(({ angle, runs }) => ({ angle, runs })),
        }
      : null,
  };
}

/** Top-N is a choice from three, not a free number: 7 rows has no layout. */
export const TOP_BUY_COUNTS = [3, 5, 10] as const;
export type TopBuyCount = (typeof TOP_BUY_COUNTS)[number];

export function isTopBuyCount(value: number): value is TopBuyCount {
  return (TOP_BUY_COUNTS as readonly number[]).includes(value);
}

/**
 * A team colour as the renderer may use it: `#RRGGBB`, uppercase, or null.
 *
 * The column is free text an organizer typed into a colour picker, and it ends
 * up inside a CSS string at raster time. Anything that is not a plain hex —
 * `red`, `url(...)`, a stray semicolon — is refused rather than interpolated.
 */
export function normalizeHexColor(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
  if (short !== null) {
    const [, r = "", g = "", b = ""] = short;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toUpperCase() : null;
}

/** How the sale reads. `sold` is the only one that carries a price. */
/**
 * `captain` is a pre-signed outcome like `icon` and `retained`: a captain the
 * team picked before the night never went to the block, so SOLD would be false
 * and there is no other verdict to print.
 *
 * `pool` is the one outcome that is not a verdict: an approved player whose
 * lot has not come up yet. It is still a true sentence — "I am in the auction,
 * bid for me" — and it is the card a player posts BEFORE the night, which is
 * when a share can still bring a bidder into the room.
 */
export type PosterOutcome = "sold" | "unsold" | "retained" | "icon" | "captain" | "pool";

export interface PlayerPosterInput {
  playerName: string;
  /** Registration number — the identity the player already sees on their page. */
  number: string | null;
  role: string;
  /** Consent-gated upstream: null means render the monogram, never a broken img. */
  photoUrl: string | null;
  outcome: PosterOutcome;
  /** Integer paise. Null unless `outcome === "sold"`. */
  pricePaise: number | null;
  teamName: string | null;
  /** The organizer's short name for the team — the crest badge prints it (QA-N1). */
  teamShortName?: string | null;
  teamCrestUrl: string | null;
  /** The buying team's colour, normalized upstream by `normalizeHexColor`. */
  teamColor?: string | null;
  competitionName: string;
  competitionLogoUrl: string | null;
  /** What the season's auction counts in: prices print as "₹…" or "… pts". */
  unit: MoneyUnit;
  /** The shirt number the organizer assigned; drawn as the hero when present. */
  jerseyNumber?: string | null;
  /** The auction's lot number, once the player has one. */
  lotNumber?: string | null;
  /** Integer paise. Only a `pool` player's opening price is printed. */
  basePricePaise?: number | null;
}

export interface PlayerPoster {
  name: string;
  numberLabel: string | null;
  roleLine: string;
  photoUrl: string | null;
  monogram: string;
  /** "SOLD" / "UNSOLD" / "RETAINED" / "ICON" / "CAPTAIN" — the stamp. */
  stamp: string;
  /** Formatted money, or null when the outcome carries none. */
  priceLabel: string | null;
  /** "SOLD TO <team>" etc — the sentence under the stamp. */
  outcomeLine: string | null;
  teamName: string | null;
  /** The team's crest badge (`crestMark`), or null with no team. */
  teamMonogram: string | null;
  teamCrestUrl: string | null;
  teamColor: string | null;
  competitionName: string;
  competitionLogoUrl: string | null;
  outcome: PosterOutcome;
  /** The name in two voices: a light first name over a heavy surname. */
  firstName: string | null;
  lastName: string;
  /**
   * The big number behind the player: their shirt number, else null. Only a
   * short run of digits qualifies — "07" is a shirt, "R67X349" is a receipt.
   */
  heroNumber: string | null;
  /** "LOT 14", or null before the auction numbers its lots. */
  lotLabel: string | null;
  /** A `pool` player's opening price, formatted; null for every verdict. */
  basePriceLabel: string | null;
}

const STAMP: Record<PosterOutcome, string> = {
  sold: "SOLD",
  unsold: "UNSOLD",
  retained: "RETAINED",
  icon: "ICON",
  captain: "CAPTAIN",
  pool: "IN THE POOL",
};

/**
 * "Rohit Yadav" → { first: "Rohit", last: "Yadav" }; a single name is all
 * surname. The split is on the LAST space: "Mohammed Azharuddin Khan" keeps
 * "Mohammed Azharuddin" together as the light line.
 */
export function splitName(name: string): { first: string | null; last: string } {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  if (parts.length <= 1) {
    return { first: null, last: parts[0] ?? name.trim() };
  }
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] ?? "" };
}

/**
 * "L003" → "3", "14" → "14". Lot numbers are stored with a prefix and padding
 * for sorting; a poster that says "LOT L003" is reading the database aloud.
 */
export function lotOf(lotNumber: string | null | undefined): string {
  const trimmed = lotNumber?.trim() ?? "";
  const digits = /^[A-Za-z]*0*(\d+)$/.exec(trimmed);
  return digits?.[1] ?? trimmed;
}

/** A shirt number worth drawing three feet tall: one to three digits, nothing else. */
export function heroNumberOf(jersey: string | null | undefined): string | null {
  const trimmed = jersey?.trim() ?? "";
  return /^\d{1,3}$/.test(trimmed) ? trimmed : null;
}

/** Names wrap badly on a poster long before they are truncated in a list. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * At most `max` LETTERS as a reader counts them, then "…". Counted in
 * graphemes, not UTF-16 units: a Hindi letter with its vowel sign is two or
 * three units, so a unit count cut "दिनेश" between न and its े and left a
 * dangling sign on the poster.
 */
function clamp(value: string, max: number): string {
  const trimmed = value.trim();
  const letters = Array.from(GRAPHEMES.segment(trimmed), (part) => part.segment);
  return letters.length <= max
    ? trimmed
    : `${letters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/**
 * The longest player and team names a poster prints whole (UX-08). Past these
 * the line is cut; below them the renderer shrinks and wraps instead.
 */
export const POSTER_NAME_MAX = 40;
export const POSTER_TEAM_MAX = 40;

/**
 * What a crest tile says when the club has no logo: the team's letters, by the
 * one rule every crest in the product uses (`teamInitialsOf`, QA-N1). A short
 * name the organizer set is printed whole when it is up to four letters
 * ("PBKS"); first-and-last-word initials gave the poster "UU" for a team the
 * auction room called "UM".
 */
export function crestMark(shortName: string | null | undefined, name: string): string {
  return teamInitialsOf(name, shortName);
}

export function monogramOf(name: string): string {
  // A person or a season: first and last word, as a letter of any script
  // (`initialsOf`). Hindi names used to come out "?". A team's crest uses
  // `teamInitialsOf` instead (QA-N1).
  return initialsOf(name) || "?";
}

/**
 * A price is rendered ONLY for a sale. An unsold player with a number under it
 * reads as a valuation nobody made, and a retained player's fee is not the
 * auction's business to publish.
 */
export function buildPlayerPoster(input: PlayerPosterInput): PlayerPoster {
  const sold = input.outcome === "sold" && input.pricePaise !== null;
  const priceLabel =
    sold && input.pricePaise !== null ? formatAmount(paise(input.pricePaise), input.unit) : null;
  const outcomeLine =
    input.outcome === "pool"
      ? null
      : input.teamName === null
        ? input.outcome === "unsold"
          ? "Unsold"
          : null
        : input.outcome === "retained"
          ? `RETAINED BY ${clamp(input.teamName, POSTER_TEAM_MAX).toUpperCase()}`
          : input.outcome === "icon"
            ? `ICON · ${clamp(input.teamName, POSTER_TEAM_MAX).toUpperCase()}`
            : input.outcome === "captain"
              ? `CAPTAIN · ${clamp(input.teamName, POSTER_TEAM_MAX).toUpperCase()}`
              : `SOLD TO ${clamp(input.teamName, POSTER_TEAM_MAX).toUpperCase()}`;
  // The renderers shrink a long name and then wrap it to two lines (UX-08);
  // this cut is only the last resort past what two lines can hold. At 22 it
  // printed "Venkatanarasimharajuv…" with half the poster empty beside it.
  const name = clamp(input.playerName, POSTER_NAME_MAX);
  // Split the WHOLE name, then clamp each voice: clamping first turned
  // "Venkataraghavan Subramaniam" into a surname of "Subra…". The renderer
  // shrinks a long surname to fit; it cannot un-truncate one.
  const split = splitName(input.playerName);
  const first = split.first === null ? null : clamp(split.first, 32);
  // The renderer shrinks, then cuts to the box (UX-08); this is the last resort.
  const last = clamp(split.last, POSTER_NAME_MAX);
  const lot = lotOf(input.lotNumber);
  const base = input.outcome === "pool" ? (input.basePricePaise ?? null) : null;
  return {
    name,
    outcome: input.outcome,
    firstName: first,
    lastName: last,
    heroNumber: heroNumberOf(input.jerseyNumber),
    lotLabel: lot === "" ? null : `LOT ${lot}`,
    basePriceLabel: base === null || base <= 0 ? null : formatAmount(paise(base), input.unit),
    numberLabel: input.number === null || input.number.trim() === "" ? null : input.number.trim(),
    roleLine: roleLabel(input.role),
    photoUrl: input.photoUrl,
    monogram: monogramOf(input.playerName),
    stamp: STAMP[input.outcome],
    priceLabel,
    outcomeLine,
    // A pool player has no team yet, whatever a stale row says.
    teamName:
      input.outcome === "pool" || input.teamName === null
        ? null
        : clamp(input.teamName, POSTER_TEAM_MAX),
    teamMonogram:
      input.outcome === "pool" || input.teamName === null
        ? null
        : crestMark(input.teamShortName, input.teamName),
    teamCrestUrl: input.outcome === "pool" ? null : input.teamCrestUrl,
    teamColor: normalizeHexColor(input.teamColor),
    competitionName: clamp(input.competitionName, 34),
    competitionLogoUrl: input.competitionLogoUrl,
  };
}

/** A shorter handle for a small tile: "Prakash Bishnoi" → "Prakash B." */
export function shortNameOf(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  if (parts.length <= 1) {
    return clamp(parts[0] ?? name, 14);
  }
  const last = parts[parts.length - 1] ?? "";
  return `${clamp(parts[0] ?? "", 12)} ${initialsOf(last) || last.slice(0, 1)}.`;
}

/** The smallest handle: the first name alone, for a face the size of a coin. */
export function firstNameOf(name: string): string {
  return clamp(name.trim().split(/\s+/)[0] ?? name, 10);
}

// --- Squad ------------------------------------------------------------------

/**
 * How a player joined the squad without (or besides) the hammer. A player can
 * be an icon AND the captain — the marks are a set, not a single label.
 */
export type PosterMark = "icon" | "captain" | "retained";

export interface TeamPosterMember {
  name: string;
  role: string;
  /** Integer paise, or null for a pre-signed icon/retained/captain player. */
  pricePaise: number | null;
  marks: readonly PosterMark[];
  /**
   * Consent- AND age-gated upstream (a poster is public the moment it is
   * forwarded). Null means the initials tile, never a broken image.
   */
  photoUrl: string | null;
  /** The shirt number the player registered with, as typed. */
  jerseyNumber?: string | null;
}

export interface TeamPosterInput {
  teamName: string;
  teamShortName?: string | null;
  teamCrestUrl: string | null;
  /** Free text from the team form; normalized here, never trusted. */
  teamColor?: string | null;
  coachName?: string | null;
  competitionName: string;
  competitionLogoUrl: string | null;
  members: readonly TeamPosterMember[];
  /** Integer paise committed at the hammer. */
  spentPaise: number;
  /** Integer paise the franchise started with. */
  pursePaise: number;
  /** What the season's auction counts in: prices print as "₹…" or "… pts". */
  unit: MoneyUnit;
}

export interface TeamPosterRow {
  name: string;
  /** For a tile too narrow for the full name. */
  shortName: string;
  firstName: string;
  monogram: string;
  roleLine: string;
  priceLabel: string | null;
  /** The ONE label a table row has room for — "ICON", "RET" or "C". */
  markerLabel: string | null;
  /** Every mark, for a face tile: "C" and "ICON" can both apply. */
  badges: readonly string[];
  isCaptain: boolean;
  /** Pre-signed as an icon or retained — a spotlight card, not a list row. */
  isMarked: boolean;
  /** Short role for a list row: BAT, BOWL, AR, WK — or the role's first word. */
  roleTag: string;
  photoUrl: string | null;
  /** A shirt number worth printing on a shirt (`heroNumberOf`), else null. */
  shirtNumber: string | null;
}

export interface TeamPoster {
  teamName: string;
  teamMonogram: string;
  teamCrestUrl: string | null;
  teamColor: string | null;
  coachName: string | null;
  /** The first captain's name, for the "Captain · X" line. */
  captainName: string | null;
  competitionName: string;
  competitionLogoUrl: string | null;
  rows: readonly TeamPosterRow[];
  squadLabel: string;
  spentLabel: string;
  remainingLabel: string;
  /** The costliest buy's price, for the stats strip; null before any sale. */
  topBuyLabel: string | null;
}

const BADGE: Record<PosterMark, string> = {
  captain: "C",
  icon: "ICON",
  retained: "RET",
};

/** Marks in the order they are read: the captain's armband before the rest. */
const MARK_ORDER: readonly PosterMark[] = ["captain", "icon", "retained"];

/** Where a member sits on the sheet: the captain leads, then the pre-signed. */
function rankOf(member: TeamPosterMember): number {
  if (member.marks.includes("captain")) {
    return 0;
  }
  if (member.marks.includes("icon")) {
    return 1;
  }
  return member.marks.includes("retained") ? 2 : 3;
}

function rowOf(member: TeamPosterMember, unit: MoneyUnit): TeamPosterRow {
  const marks = MARK_ORDER.filter((mark) => member.marks.includes(mark));
  // A table row has room for one word; ICON is the one people look for, and
  // "C" beside a price is the captain the room bought.
  const primary = marks.includes("icon") ? "icon" : (marks[0] ?? null);
  return {
    name: clamp(member.name, 20),
    shortName: shortNameOf(member.name),
    firstName: firstNameOf(member.name),
    monogram: monogramOf(member.name),
    roleLine: roleLabel(member.role),
    priceLabel: member.pricePaise === null ? null : formatAmount(paise(member.pricePaise), unit),
    markerLabel: primary === null ? null : BADGE[primary],
    badges: marks.map((mark) => BADGE[mark]),
    isCaptain: marks.includes("captain"),
    isMarked: marks.length > 0,
    roleTag: roleTagOf(member.role),
    photoUrl: member.photoUrl,
    shirtNumber: heroNumberOf(member.jerseyNumber),
  };
}

const ROLE_TAG: Record<string, string> = {
  batter: "BAT",
  bowler: "BOWL",
  all_rounder: "AR",
  wicket_keeper: "WK",
};

/** A role in four letters or fewer, for a list row with no room for "All-rounder". */
export function roleTagOf(role: string | null): string {
  if (role === null || role.trim() === "") {
    return "";
  }
  return ROLE_TAG[role] ?? roleLabel(role).split(/[\s-]/)[0]?.slice(0, 4).toUpperCase() ?? "";
}

export interface SpotlightCard {
  readonly row: TeamPosterRow;
  /** CAPTAIN, ICON, RETAINED, TOP BUY — or none, for a card filled by price alone. */
  readonly badge: string | null;
}

/**
 * WHO GETS A BIG CARD on the squad sheet: the players a team is known by.
 *
 * The captain, then icons, then retained players — the ones named before the
 * night — up to three. A squad with fewer than three of those fills the row
 * from its purchases, priciest first (the order rows arrive in), and the first
 * of those is the TOP BUY when the money is on the poster. Everyone else is a
 * list row, in the order they came. Pure, so the choice is tested, not eyeballed.
 */
export function squadSpotlight(
  rows: readonly TeamPosterRow[],
  options: { readonly prices: boolean; readonly max?: number },
): { spotlight: SpotlightCard[]; rest: TeamPosterRow[] } {
  const max = options.max ?? 3;
  const spotlight: SpotlightCard[] = [];
  for (const row of rows) {
    if (spotlight.length >= max) {
      break;
    }
    if (row.isMarked) {
      spotlight.push({
        row,
        badge: row.isCaptain ? "CAPTAIN" : row.badges.includes("ICON") ? "ICON" : "RETAINED",
      });
    }
  }
  let topBuyGiven = false;
  for (const row of rows) {
    if (spotlight.length >= max) {
      break;
    }
    if (!row.isMarked) {
      const top: boolean = options.prices && row.priceLabel !== null && !topBuyGiven;
      topBuyGiven ||= top;
      spotlight.push({ row, badge: top ? "TOP BUY" : null });
    }
  }
  const chosen = new Set(spotlight.map((card) => card.row));
  return { spotlight, rest: rows.filter((row) => !chosen.has(row)) };
}

/**
 * The squad poster — the one an OWNER posts, and the more valuable of the two:
 * one image covers fifteen players and lands in the group where next season's
 * organizers are already reading.
 *
 * Rows are NOT truncated to a fixed count here. How many fit is a layout
 * question and belongs to the renderer, which knows the size it is drawing;
 * silently dropping players in a pure model would mean a squad poster that
 * quietly omits somebody's name.
 *
 * The ORDER is decided here: captain first, then icons, then retained, then the
 * room's purchases in the order they arrived (the source sends them priciest
 * first). A stable sort, so equal ranks keep the source's order.
 */
export function buildTeamPoster(input: TeamPosterInput): TeamPoster {
  const remaining = Math.max(0, input.pursePaise - input.spentPaise);
  const ordered = input.members
    .map((member, index) => ({ member, index }))
    .sort((a, b) => rankOf(a.member) - rankOf(b.member) || a.index - b.index)
    .map(({ member }) => member);
  const captain = ordered.find((member) => member.marks.includes("captain"));
  const coach = input.coachName?.trim() ?? "";
  return {
    teamName: clamp(input.teamName, POSTER_TEAM_MAX),
    teamMonogram: crestMark(input.teamShortName, input.teamName),
    teamCrestUrl: input.teamCrestUrl,
    teamColor: normalizeHexColor(input.teamColor),
    coachName: coach === "" ? null : clamp(coach, 24),
    captainName: captain === undefined ? null : clamp(captain.name, 24),
    competitionName: clamp(input.competitionName, 34),
    competitionLogoUrl: input.competitionLogoUrl,
    rows: ordered.map((member) => rowOf(member, input.unit)),
    squadLabel: `${String(input.members.length)} player${input.members.length === 1 ? "" : "s"}`,
    spentLabel: formatAmount(paise(input.spentPaise), input.unit),
    remainingLabel: formatAmount(paise(remaining), input.unit),
    topBuyLabel: topBuyOf(input.members, input.unit),
  };
}

function topBuyOf(members: readonly TeamPosterMember[], unit: MoneyUnit): string | null {
  const prices = members
    .map((member) => member.pricePaise)
    .filter((price): price is number => price !== null && price > 0);
  return prices.length === 0 ? null : formatAmount(paise(Math.max(...prices)), unit);
}

// --- Top buys ---------------------------------------------------------------

export interface TopBuyInput {
  playerName: string;
  role: string;
  photoUrl: string | null;
  /** Integer paise. Only SOLD lots are buys; the source never sends others. */
  pricePaise: number;
  teamName: string;
  /** The organizer's short name for the team — the crest badge prints it. */
  teamShortName?: string | null;
  teamColor?: string | null;
  teamCrestUrl: string | null;
}

export interface TopBuysPosterInput {
  competitionName: string;
  competitionLogoUrl: string | null;
  buys: readonly TopBuyInput[];
  count: TopBuyCount;
  /** What the season's auction counts in: prices print as "₹…" or "… pts". */
  unit: MoneyUnit;
}

export interface TopBuyRow {
  rank: number;
  /** "01" — a two-digit rank reads as a chart position, "1" as a list item. */
  rankLabel: string;
  name: string;
  shortName: string;
  monogram: string;
  roleLine: string;
  priceLabel: string;
  teamName: string;
  teamMonogram: string;
  teamColor: string | null;
  teamCrestUrl: string | null;
  photoUrl: string | null;
}

export interface TopBuysPoster {
  competitionName: string;
  competitionLogoUrl: string | null;
  /** "TOP 5 BUYS" — or fewer, honestly, when fewer were sold. */
  title: string;
  chip: string;
  rows: readonly TopBuyRow[];
}

/**
 * The night's biggest signings, ranked.
 *
 * The title counts what is ON the poster, not what was asked for: a season
 * that sold three players asked for a "Top 5" gets "TOP 3 BUYS", because a
 * headline promising five above three rows is the kind of small lie that makes
 * everything under it look made up. Ties keep the source's order (it sorts by
 * price, then by sale), so the same night always ranks the same way.
 */
export function buildTopBuysPoster(input: TopBuysPosterInput): TopBuysPoster {
  const ranked = input.buys
    .map((buy, index) => ({ buy, index }))
    .sort((a, b) => b.buy.pricePaise - a.buy.pricePaise || a.index - b.index)
    .slice(0, input.count)
    .map(({ buy }, index): TopBuyRow => ({
      rank: index + 1,
      rankLabel: String(index + 1).padStart(2, "0"),
      name: clamp(buy.playerName, 22),
      shortName: shortNameOf(buy.playerName),
      monogram: monogramOf(buy.playerName),
      roleLine: roleLabel(buy.role),
      priceLabel: formatAmount(paise(buy.pricePaise), input.unit),
      teamName: clamp(buy.teamName, POSTER_TEAM_MAX),
      teamMonogram: crestMark(buy.teamShortName, buy.teamName),
      teamColor: normalizeHexColor(buy.teamColor),
      teamCrestUrl: buy.teamCrestUrl,
      photoUrl: buy.photoUrl,
    }));
  const shown = ranked.length;
  return {
    competitionName: clamp(input.competitionName, 34),
    competitionLogoUrl: input.competitionLogoUrl,
    title: shown === 1 ? "TOP BUY" : `TOP ${String(shown)} BUYS`,
    chip: `Top ${String(shown)}`,
    rows: ranked,
  };
}

// --- Season: every squad ----------------------------------------------------

export interface SeasonSquadInput {
  teamName: string;
  teamShortName?: string | null;
  teamColor?: string | null;
  teamCrestUrl: string | null;
  members: readonly TeamPosterMember[];
  spentPaise: number;
}

/**
 * `before` — no lot has come up yet: the sheet is the pre-auction snapshot of
 * every team with the captains and icons already named, and it carries no
 * money. `after` — the results sheet. Decided upstream from the auction row.
 */
export type SeasonStage = "before" | "after";

export interface SeasonPosterInput {
  competitionName: string;
  competitionLogoUrl: string | null;
  squads: readonly SeasonSquadInput[];
  /** What the season's auction counts in: prices print as "₹…" or "… pts". */
  unit: MoneyUnit;
  /** Absent means `after` — the sheet as it always was. */
  stage?: SeasonStage;
}

export interface SeasonSquad {
  teamName: string;
  teamMonogram: string;
  teamColor: string | null;
  teamCrestUrl: string | null;
  countLabel: string;
  spentLabel: string;
  rows: readonly TeamPosterRow[];
}

export interface SeasonPoster {
  competitionName: string;
  competitionLogoUrl: string | null;
  stage: SeasonStage;
  chip: string;
  /** "48 players · 6 teams" — the line that holds with prices hidden. */
  countLine: string;
  /** Total committed at the hammer across every squad. */
  spentLabel: string;
  squads: readonly SeasonSquad[];
  /** The largest squad — what the grid has to be sized for. */
  largestSquad: number;
}

/**
 * "6 teams · 6 captains · 12 icons" — before the night, the players on the
 * sheet are the named ones, so the line counts them by what they are named.
 * A player who is captain AND icon counts once in each.
 */
function snapshotLine(squads: readonly SeasonSquadInput[], teamsLabel: string): string {
  const members = squads.flatMap((squad) => squad.members);
  const counted = (mark: PosterMark, one: string, many: string): string | null => {
    const n = members.filter((member) => member.marks.includes(mark)).length;
    return n === 0 ? null : `${String(n)} ${n === 1 ? one : many}`;
  };
  return [
    teamsLabel,
    counted("captain", "captain", "captains"),
    counted("icon", "icon", "icons"),
    counted("retained", "retained", "retained"),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/**
 * Every squad on one poster — the "results" sheet a club pins after the night.
 *
 * Squads keep the source's order (alphabetical, like every other team list), and
 * each squad is ordered exactly as its own squad poster orders it, through the
 * same `buildTeamPoster` rules, so the two posters never disagree about who
 * leads a team.
 */
export function buildSeasonPoster(input: SeasonPosterInput): SeasonPoster {
  const squads = input.squads.map((squad): SeasonSquad => {
    const team = buildTeamPoster({
      teamName: squad.teamName,
      teamShortName: squad.teamShortName ?? null,
      teamCrestUrl: squad.teamCrestUrl,
      teamColor: squad.teamColor ?? null,
      competitionName: input.competitionName,
      competitionLogoUrl: input.competitionLogoUrl,
      members: squad.members,
      spentPaise: squad.spentPaise,
      pursePaise: squad.spentPaise,
      unit: input.unit,
    });
    return {
      teamName: clamp(squad.teamName, 20),
      teamMonogram: team.teamMonogram,
      teamColor: team.teamColor,
      teamCrestUrl: squad.teamCrestUrl,
      countLabel: team.squadLabel,
      spentLabel: team.spentLabel,
      rows: team.rows,
    };
  });
  const players = input.squads.reduce((total, squad) => total + squad.members.length, 0);
  const spent = input.squads.reduce((total, squad) => total + squad.spentPaise, 0);
  const teamsLabel = `${String(squads.length)} team${squads.length === 1 ? "" : "s"}`;
  const stage = input.stage ?? "after";
  return {
    competitionName: clamp(input.competitionName, 34),
    competitionLogoUrl: input.competitionLogoUrl,
    stage,
    chip: teamsLabel,
    countLine:
      stage === "before"
        ? snapshotLine(input.squads, teamsLabel)
        : `${String(players)} player${players === 1 ? "" : "s"} · ${teamsLabel}`,
    spentLabel: formatAmount(paise(spent), input.unit),
    squads,
    largestSquad: squads.reduce((max, squad) => Math.max(max, squad.rows.length), 0),
  };
}

// --- Every team its own colour ------------------------------------------------

/**
 * Saturated, mutually distinct colours for teams whose organizer set none
 * (founder, 2026-10-08: "each team a different colour"). Picked by name they
 * collided — three crimson squads in a ten-team season — so they are dealt per
 * SEASON instead (`seasonTeamColours`).
 */
export const TEAM_PALETTE = [
  "#14B8A6", // teal
  "#2563EB", // blue
  "#EA580C", // orange
  "#DC2626", // red
  "#7C3AED", // violet
  "#16A34A", // green
  "#DB2777", // magenta
  "#0891B2", // cyan
  "#CA8A04", // mustard
  "#4F46E5", // indigo
  "#BE123C", // rose
  "#65A30D", // lime
] as const;

/**
 * Each team's colour for the season's posters: the organizer's own where set,
 * otherwise the next palette colour no other team in the season wears, dealt
 * in the teams' creation order (ids are ULIDs) so a team's colour never moves
 * when another team is added later. Past twelve, the palette repeats.
 */
export function seasonTeamColours(
  teams: readonly { id: string; color: string | null }[],
): Map<string, string> {
  const ordered = [...teams].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const used = new Set<string>();
  for (const team of ordered) {
    const own = normalizeHexColor(team.color);
    if (own !== null) {
      used.add(own);
    }
  }
  const out = new Map<string, string>();
  let next = 0;
  for (const team of ordered) {
    const own = normalizeHexColor(team.color);
    if (own !== null) {
      out.set(team.id, own);
      continue;
    }
    const free = TEAM_PALETTE.find((colour) => !used.has(colour));
    const colour = free ?? TEAM_PALETTE[next % TEAM_PALETTE.length] ?? TEAM_PALETTE[0];
    next += 1;
    used.add(colour);
    out.set(team.id, colour);
  }
  return out;
}
