import { describe, expect, it } from "vitest";

import {
  buildPlayerPoster,
  buildResultPoster,
  buildSeasonPoster,
  buildTeamPoster,
  buildTopBuysPoster,
  firstNameOf,
  heroNumberOf,
  isPosterKind,
  isPosterSize,
  isPosterTheme,
  isTopBuyCount,
  monogramOf,
  normalizeHexColor,
  POSTER_KIND_SIZES,
  POSTER_KINDS,
  POSTER_SIZES,
  shortNameOf,
  splitName,
  type PlayerPosterInput,
  type ResultPosterInput,
  type PosterMark,
  type TeamPosterInput,
  type TeamPosterMember,
  type TopBuyInput,
  roleTagOf,
  squadSpotlight,
  seasonTeamColours,
} from "./poster";

const PLAYER: PlayerPosterInput = {
  playerName: "Mangilal Bishnoi",
  number: "236",
  role: "all_rounder",
  photoUrl: "https://media.example/p.jpg",
  outcome: "sold",
  pricePaise: 400_000,
  teamName: "Jhoomar 29",
  teamCrestUrl: "https://media.example/c.png",
  competitionName: "Bishnoi Sports Club Bangalore",
  competitionLogoUrl: null,
  unit: "inr",
};

describe("result poster", () => {
  const result: ResultPosterInput = {
    competitionName: "MPL 2026",
    competitionLogoUrl: null,
    fixtureNumber: "7",
    headline: "Royals win",
    margin: "by 6 wickets",
    trustLabel: "Unverified",
    teams: [
      { name: "Marwar Royals", score: "158/4 (18.2)", color: "#a23" },
      { name: "Jodhpur Strikers", score: "154/8 (20)", color: null },
    ],
    playerOfMatch: {
      name: "Neel Mehta",
      photoUrl: null,
      figures: "58* (37) · 2 for 27",
      shots: [
        { angle: 90, runs: 4 },
        { angle: 220, runs: 6 },
      ],
    },
  };
  it("keeps the actual result, trust, scores and recorded winning-player shots", () => {
    const poster = buildResultPoster(result);
    expect(poster.fixtureLabel).toBe("MATCH 7");
    expect(poster.teams[0]).toEqual({
      name: "Marwar Royals",
      score: "158/4 (18.2)",
      color: "#AA2233",
    });
    expect(poster.trustLabel).toBe("Unverified");
    expect(poster.playerOfMatch).toEqual({ ...result.playerOfMatch, monogram: "NM" });
    expect(result.teams[0]?.color).toBe("#a23");
  });
  it("does not invent a winner, face or wagon when the award is unavailable", () => {
    expect(
      buildResultPoster({ ...result, headline: "No result", playerOfMatch: null }).playerOfMatch,
    ).toBeNull();
    const minor = buildResultPoster({
      ...result,
      playerOfMatch: { name: "NM", photoUrl: null, figures: "58 (37)", shots: [] },
    });
    expect(minor.playerOfMatch?.name).toBe("NM");
    expect(minor.playerOfMatch?.photoUrl).toBeNull();
    expect(minor.playerOfMatch?.shots).toEqual([]);
  });
  it("bounds long copy and excludes unusable shot coordinates without adding synthetic shots", () => {
    const poster = buildResultPoster({
      ...result,
      headline: "Winner ".repeat(30),
      playerOfMatch: {
        name: "Neel",
        photoUrl: null,
        figures: "58 (37)",
        shots: [
          { angle: NaN, runs: 4 },
          { angle: 20, runs: 0 },
          { angle: 10, runs: 1 },
        ],
      },
    });
    expect(poster.headline.endsWith("…")).toBe(true);
    expect(poster.playerOfMatch?.shots).toEqual([{ angle: 10, runs: 1 }]);
    expect(POSTER_KIND_SIZES.result).toEqual(["square", "portrait", "story"]);
  });
});

describe("player poster", () => {
  it("renders the sale: stamp, price and the buying team", () => {
    const p = buildPlayerPoster(PLAYER);
    expect(p.stamp).toBe("SOLD");
    expect(p.priceLabel).toBe("₹4,000");
    expect(p.outcomeLine).toBe("SOLD TO JHOOMAR 29");
    expect(buildPlayerPoster({ ...PLAYER, unit: "points" }).priceLabel).toBe("4,000 pts");
    expect(p.numberLabel).toBe("236");
    // The role is the SHARED label, not the raw column — the live screens
    // rendered "all rounder" for years by string-replacing the underscore.
    expect(p.roleLine).not.toContain("_");
    expect(p.roleLine.toLowerCase()).toContain("rounder");
  });

  /*
   * A price is rendered ONLY for a sale. An unsold player with a number under
   * their face reads as a valuation nobody made — and it would be the one
   * number on a poster the player is most likely to post about themselves.
   */
  it("never prices an UNSOLD player", () => {
    const p = buildPlayerPoster({
      ...PLAYER,
      outcome: "unsold",
      pricePaise: 400_000,
      teamName: null,
    });
    expect(p.stamp).toBe("UNSOLD");
    expect(p.priceLabel).toBeNull();
    expect(p.outcomeLine).toBe("Unsold");
  });

  it("never prices a RETAINED or ICON player, but still names the squad", () => {
    for (const outcome of ["retained", "icon"] as const) {
      const p = buildPlayerPoster({ ...PLAYER, outcome, pricePaise: 900_000 });
      expect(p.priceLabel).toBeNull();
      expect(p.outcomeLine).toContain("JHOOMAR 29");
    }
  });

  it("falls back to a monogram when consent withheld the photo", () => {
    const p = buildPlayerPoster({ ...PLAYER, photoUrl: null });
    expect(p.photoUrl).toBeNull();
    expect(p.monogram).toBe("MB");
  });

  // UX-08: the renderer shrinks and wraps a long name; the model keeps it
  // whole up to what two lines can hold, and only cuts past that.
  it("keeps a long name and team whole for the renderer to wrap", () => {
    const p = buildPlayerPoster({
      ...PLAYER,
      playerName: "Venkatanarasimharajuvaripeta Subramaniam",
      teamName: "UX Mumbai Mavericks Cricket Club United",
    });
    expect(p.name).toBe("Venkatanarasimharajuvaripeta Subramaniam");
    expect(p.firstName).toBe("Venkatanarasimharajuvaripeta");
    expect(p.teamName).toBe("UX Mumbai Mavericks Cricket Club United");
  });

  it("clamps a name that would wrap off the poster", () => {
    const p = buildPlayerPoster({
      ...PLAYER,
      playerName: "Venkataraghavan Subramaniam Krishnamurthy Ramachandran Iyer",
    });
    expect(p.name.length).toBeLessThanOrEqual(40);
    expect(p.name.endsWith("…")).toBe(true);
  });

  it("treats a blank number as absent rather than printing an empty badge", () => {
    expect(buildPlayerPoster({ ...PLAYER, number: "   " }).numberLabel).toBeNull();
    expect(buildPlayerPoster({ ...PLAYER, number: null }).numberLabel).toBeNull();
  });
});

const TEAM: TeamPosterInput = {
  teamName: "Jhoomar 29",
  teamCrestUrl: null,
  competitionName: "BSCB-5",
  competitionLogoUrl: null,
  members: [
    { name: "Mlaram", role: "all_rounder", pricePaise: 400_000, marks: [], photoUrl: null },
    {
      name: "Prakash Bishnoi",
      role: "bowler",
      pricePaise: 2_100_000,
      marks: ["captain"],
      photoUrl: "data:image/jpeg;base64,AA",
    },
    { name: "Bhaira Ram", role: "batsman", pricePaise: null, marks: ["icon"], photoUrl: null },
  ],
  spentPaise: 2_500_000,
  pursePaise: 9_700_000,
  unit: "inr",
};

describe("team poster", () => {
  it("lists the squad with prices, markers and the money left", () => {
    const t = buildTeamPoster(TEAM);
    expect(t.rows).toHaveLength(3);
    expect(t.squadLabel).toBe("3 players");
    expect(t.spentLabel).toBe("₹25,000");
    expect(t.remainingLabel).toBe("₹72,000");
    const pts = buildTeamPoster({ ...TEAM, unit: "points" });
    expect(pts.spentLabel).toBe("25,000 pts");
    expect(pts.remainingLabel).toBe("72,000 pts");
    expect(pts.rows[0]?.priceLabel).toBe("21,000 pts");
    // The captain leads the sheet, and carries the face the source sent.
    expect(t.rows[0]?.markerLabel).toBe("C");
    expect(t.rows[0]?.isCaptain).toBe(true);
    expect(t.rows[0]?.photoUrl).toBe("data:image/jpeg;base64,AA");
    expect(t.captainName).toBe("Prakash Bishnoi");
  });

  it("orders captain, icon, retained, then the room's buys in the source's order", () => {
    const member = (name: string, marks: TeamPosterMember["marks"]): TeamPosterMember => ({
      name,
      role: "batter",
      pricePaise: marks.length === 0 ? 100_000 : null,
      marks,
      photoUrl: null,
    });
    const t = buildTeamPoster({
      ...TEAM,
      members: [
        member("Bought One", []),
        member("Kept", ["retained"]),
        member("Bought Two", []),
        member("Star", ["icon"]),
        member("Skipper", ["captain"]),
      ],
    });
    expect(t.rows.map((row) => row.name)).toEqual([
      "Skipper",
      "Star",
      "Kept",
      "Bought One",
      "Bought Two",
    ]);
  });

  it("badges an icon who is also the captain with BOTH marks", () => {
    const t = buildTeamPoster({
      ...TEAM,
      members: [
        {
          name: "Bhaira Ram",
          role: "batsman",
          marks: ["icon", "captain"],
          pricePaise: null,
          photoUrl: null,
        },
      ],
    });
    expect(t.rows[0]?.badges).toEqual(["C", "ICON"]);
    // A table row has room for one word, and ICON is the one people look for.
    expect(t.rows[0]?.markerLabel).toBe("ICON");
  });

  it("names the coach, refuses a colour that is not a hex, and keeps one that is", () => {
    const t = buildTeamPoster({ ...TEAM, coachName: "  Ramesh Godara ", teamColor: "#1f6f43" });
    expect(t.coachName).toBe("Ramesh Godara");
    expect(t.teamColor).toBe("#1F6F43");
    expect(buildTeamPoster({ ...TEAM, coachName: "  ", teamColor: "red" })).toMatchObject({
      coachName: null,
      teamColor: null,
    });
  });

  /*
   * A pre-signed icon never went under the hammer, so it has no price. Printing
   * ₹0 beside their name would read as "the club paid nothing for them".
   */
  it("prices no pre-signed player", () => {
    const t = buildTeamPoster(TEAM);
    const icon = t.rows.find((row) => row.name === "Bhaira Ram");
    expect(icon?.priceLabel).toBeNull();
    expect(icon?.markerLabel).toBe("ICON");
  });

  it("never reports negative money left, however the purse was configured", () => {
    const t = buildTeamPoster({ ...TEAM, spentPaise: 99_999_999, pursePaise: 100_000 });
    expect(t.remainingLabel).toBe("₹0");
  });

  /*
   * How many rows FIT is the renderer's problem — it knows the size it is
   * drawing. A pure model that silently dropped players would produce a squad
   * poster missing somebody's name, which is the one bug nobody would report
   * and everybody would notice.
   */
  it("drops nobody from a large squad", () => {
    const members = Array.from({ length: 18 }, (_, i) => ({
      name: `Player ${String(i)}`,
      role: "batsman",
      pricePaise: 100_000,
      marks: [],
      photoUrl: null,
    }));
    expect(buildTeamPoster({ ...TEAM, members }).rows).toHaveLength(18);
  });

  it("says '1 player' rather than '1 players'", () => {
    expect(buildTeamPoster({ ...TEAM, members: TEAM.members.slice(0, 1) }).squadLabel).toBe(
      "1 player",
    );
  });
});

describe("poster shapes and themes", () => {
  /*
   * 1080 wide because that is what a phone uploads without re-compressing, and
   * NOT 1200x630 — the link-preview shape, which is wrong for the two places a
   * poster is actually posted.
   */
  it("offers a feed square, a 4:5 feed portrait and a full-bleed story, all 1080 wide", () => {
    expect(POSTER_SIZES.square).toEqual({ width: 1080, height: 1080 });
    expect(POSTER_SIZES.portrait).toEqual({ width: 1080, height: 1350 });
    expect(POSTER_SIZES.story).toEqual({ width: 1080, height: 1920 });
  });

  it("draws every kind in at least one size, and the whole season only tall", () => {
    for (const kind of POSTER_KINDS) {
      expect(POSTER_KIND_SIZES[kind].length).toBeGreaterThan(0);
      expect(isPosterKind(kind)).toBe(true);
    }
    expect(POSTER_KIND_SIZES.season).not.toContain("square");
    expect(isPosterKind("constructor")).toBe(false);
    expect(isTopBuyCount(5)).toBe(true);
    expect(isTopBuyCount(7)).toBe(false);
  });

  it("validates theme and size from untrusted query strings", () => {
    expect(isPosterTheme("gold")).toBe(true);
    expect(isPosterTheme("../../etc/passwd")).toBe(false);
    expect(isPosterSize("story")).toBe(true);
    expect(isPosterSize("portrait")).toBe(true);
    expect(isPosterTheme("matchday")).toBe(true);
    expect(isPosterTheme("minimal")).toBe(true);
    expect(isPosterSize("banner")).toBe(false);
  });

  it("builds a monogram from one name, two names, or nonsense", () => {
    expect(monogramOf("Mlaram")).toBe("M");
    expect(monogramOf("Dev Nair")).toBe("DN");
    expect(monogramOf("  ")).toBe("?");
  });

  /*
   * Found by looking at a rendered poster, not by reading the function: a demo
   * season called "Demo Cup (settled)" wore the monogram "D(" on its crest tile,
   * because the bracketed word had a letter in it and then contributed its
   * opening parenthesis. Bracketed suffixes are an ordinary way to name a
   * season, so this is the common case, not an exotic one.
   */
  it("takes initials from LETTERS, so a bracketed season is not 'D('", () => {
    expect(monogramOf("Demo Cup (settled)")).toBe("DS");
    expect(monogramOf("Bishnoi Sports Club (Bangalore)")).toBe("BB");
    expect(monogramOf("'Quoted' Name")).toBe("QN");
    expect(monogramOf("!!! ???")).toBe("?");
  });
});

describe("names and colours for small tiles", () => {
  it("shortens to a first name and an initial, and never below one word", () => {
    expect(shortNameOf("Prakash Bishnoi")).toBe("Prakash B.");
    expect(shortNameOf("Mlaram")).toBe("Mlaram");
    expect(shortNameOf("  Dev  Kumar  Nair ")).toBe("Dev N.");
    expect(firstNameOf("Venkataraghavan Subramaniam")).toBe("Venkatara…");
  });

  it("normalizes a team colour, and refuses anything that could escape a CSS string", () => {
    expect(normalizeHexColor("#abc")).toBe("#AABBCC");
    expect(normalizeHexColor(" #1d4e89 ")).toBe("#1D4E89");
    for (const bad of ["red", "#12345", "url(x)", "#123456;background:red", "", null, undefined]) {
      expect(normalizeHexColor(bad)).toBeNull();
    }
  });
});

const BUY = (name: string, price: number, team = "Alpha XI"): TopBuyInput => ({
  playerName: name,
  role: "batter",
  photoUrl: null,
  pricePaise: price,
  teamName: team,
  teamColor: "#1d4e89",
  teamCrestUrl: null,
});

describe("top buys poster", () => {
  it("ranks by price, highest first, and keeps the source's order on a tie", () => {
    const p = buildTopBuysPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      count: 3,
      buys: [
        BUY("Cheap", 100_000),
        BUY("Tie A", 500_000),
        BUY("Top", 900_000),
        BUY("Tie B", 500_000),
      ],
    });
    expect(p.rows.map((row) => row.name)).toEqual(["Top", "Tie A", "Tie B"]);
    expect(p.rows.map((row) => row.rankLabel)).toEqual(["01", "02", "03"]);
    expect(p.rows[0]?.priceLabel).toBe("₹9,000");
    expect(p.rows[0]?.teamColor).toBe("#1D4E89");
    expect(p.title).toBe("TOP 3 BUYS");
  });

  it("prints points, never rupees, in a points season", () => {
    const p = buildTopBuysPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "points",
      count: 3,
      buys: [BUY("Top", 125_000)],
    });
    expect(p.rows[0]?.priceLabel).toBe("1,250 pts");
  });

  it("titles what is ON the poster, not what was asked for", () => {
    const two = buildTopBuysPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      count: 10,
      buys: [BUY("One", 100_000), BUY("Two", 200_000)],
    });
    expect(two.title).toBe("TOP 2 BUYS");
    expect(two.chip).toBe("Top 2");
    const one = buildTopBuysPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      count: 5,
      buys: [BUY("One", 100_000)],
    });
    expect(one.title).toBe("TOP BUY");
  });
});

describe("season poster", () => {
  it("counts every player and every rupee, and orders each squad like its own poster", () => {
    const p = buildSeasonPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      squads: [
        {
          teamName: "Alpha XI",
          teamColor: "#1f6f43",
          teamCrestUrl: null,
          members: TEAM.members,
          spentPaise: 2_500_000,
        },
        {
          teamName: "Beta United",
          teamCrestUrl: null,
          members: TEAM.members.slice(0, 1),
          spentPaise: 400_000,
        },
      ],
    });
    expect(p.countLine).toBe("4 players · 2 teams");
    expect(p.chip).toBe("2 teams");
    expect(p.spentLabel).toBe("₹29,000");
    expect(p.largestSquad).toBe(3);
    expect(p.squads[0]?.rows[0]?.isCaptain).toBe(true);
    expect(p.squads[0]?.teamColor).toBe("#1F6F43");
    expect(p.squads[1]?.countLabel).toBe("1 player");
  });

  it("totals in points in a points season", () => {
    const p = buildSeasonPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "points",
      squads: [
        { teamName: "Alpha XI", teamCrestUrl: null, members: TEAM.members, spentPaise: 2_500_000 },
      ],
    });
    expect(p.spentLabel).toBe("25,000 pts");
    expect(p.squads[0]?.spentLabel).toBe("25,000 pts");
  });

  it("is the results sheet unless told otherwise", () => {
    const p = buildSeasonPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      squads: [{ teamName: "Alpha XI", teamCrestUrl: null, members: [], spentPaise: 0 }],
    });
    expect(p.stage).toBe("after");
  });

  it("before the night, counts the teams by the captains and icons they already have", () => {
    const member = (name: string, marks: PosterMark[]): TeamPosterMember => ({
      name,
      role: "batter",
      pricePaise: null,
      marks,
      photoUrl: null,
    });
    const p = buildSeasonPoster({
      competitionName: "BSCB-5",
      competitionLogoUrl: null,
      unit: "inr",
      stage: "before",
      squads: [
        {
          teamName: "Alpha XI",
          teamCrestUrl: null,
          members: [member("A", ["captain", "icon"]), member("B", ["icon"])],
          spentPaise: 0,
        },
        {
          teamName: "Beta United",
          teamCrestUrl: null,
          members: [member("C", ["captain"])],
          spentPaise: 0,
        },
        { teamName: "Gamma", teamCrestUrl: null, members: [], spentPaise: 0 },
      ],
    });
    expect(p.stage).toBe("before");
    expect(p.countLine).toBe("3 teams · 2 captains · 2 icons");
    expect(p.squads[0]?.rows[0]?.badges).toEqual(["C", "ICON"]);
  });
});

describe("player poster — the v3 name, number and pool", () => {
  it("splits a name into a light first line and a heavy surname", () => {
    expect(splitName("Rohit Yadav")).toEqual({ first: "Rohit", last: "Yadav" });
    expect(splitName("Mohammed Azharuddin Khan")).toEqual({
      first: "Mohammed Azharuddin",
      last: "Khan",
    });
    expect(splitName("  Dhoni ")).toEqual({ first: null, last: "Dhoni" });
  });

  it("draws a shirt number as the hero, never a registration code", () => {
    expect(heroNumberOf("7")).toBe("7");
    expect(heroNumberOf(" 07 ")).toBe("07");
    expect(heroNumberOf("R67X349")).toBeNull();
    expect(heroNumberOf("1234")).toBeNull();
    expect(heroNumberOf(null)).toBeNull();
    expect(buildPlayerPoster({ ...PLAYER, jerseyNumber: "14" }).heroNumber).toBe("14");
  });

  it("labels the lot once the auction has numbered it", () => {
    expect(buildPlayerPoster({ ...PLAYER, lotNumber: "14" }).lotLabel).toBe("LOT 14");
    expect(buildPlayerPoster({ ...PLAYER, lotNumber: " " }).lotLabel).toBeNull();
    // Stored "L003" is a sort key, not something to print.
    expect(buildPlayerPoster({ ...PLAYER, lotNumber: "L003" }).lotLabel).toBe("LOT 3");
    expect(buildPlayerPoster({ ...PLAYER, lotNumber: "L010" }).lotLabel).toBe("LOT 10");
  });

  /*
   * A pool card is a true sentence about a night that has not happened. It
   * carries the opening price and no team, whatever a stale row says — and no
   * sale price, because nobody has paid one.
   */
  it("prints a pool player's base price and no team or sale", () => {
    const p = buildPlayerPoster({
      ...PLAYER,
      outcome: "pool",
      pricePaise: 400_000,
      basePricePaise: 200_000,
    });
    expect(p.stamp).toBe("IN THE POOL");
    expect(p.priceLabel).toBeNull();
    expect(p.basePriceLabel).toBe("₹2,000");
    expect(p.teamName).toBeNull();
    expect(p.outcomeLine).toBeNull();
  });

  it("never prints a base price on a verdict", () => {
    expect(buildPlayerPoster({ ...PLAYER, basePricePaise: 200_000 }).basePriceLabel).toBeNull();
  });
});

describe("player poster — long names", () => {
  it("keeps a long surname whole instead of cutting it mid-word", () => {
    const p = buildPlayerPoster({ ...PLAYER, playerName: "Venkataraghavan Subramaniam" });
    expect(p.firstName).toBe("Venkataraghavan");
    expect(p.lastName).toBe("Subramaniam");
  });
});

describe("player poster — a points season's pool card", () => {
  it("prints the base price in points, never rupees", () => {
    const p = buildPlayerPoster({
      ...PLAYER,
      unit: "points",
      outcome: "pool",
      pricePaise: null,
      teamName: null,
      basePricePaise: 5_000,
    });
    expect(p.basePriceLabel).toBe("50 pts");
    expect(p.basePriceLabel).not.toContain("₹");
  });
});

describe("squadSpotlight — who gets a big card on the squad sheet", () => {
  const member = (
    name: string,
    marks: ("captain" | "icon" | "retained")[],
    price: number | null,
  ) => ({
    name,
    role: "batter",
    pricePaise: price,
    marks,
    photoUrl: null,
  });
  const poster = (members: ReturnType<typeof member>[]) =>
    buildTeamPoster({
      teamName: "Tigers",
      teamCrestUrl: null,
      competitionName: "BPL-4",
      competitionLogoUrl: null,
      members,
      spentPaise: 0,
      pursePaise: 0,
      unit: "inr",
    });

  it("the captain and icons first, then the top buy", () => {
    const { rows, topBuyLabel } = poster([
      member("Buy A", [], 900000),
      member("Cap", ["captain"], null),
      member("Icon", ["icon"], null),
      member("Buy B", [], 500000),
    ]);
    const { spotlight, rest } = squadSpotlight(rows, { prices: true });
    expect(spotlight.map((card) => [card.row.name, card.badge])).toEqual([
      ["Cap", "CAPTAIN"],
      ["Icon", "ICON"],
      ["Buy A", "TOP BUY"],
    ]);
    expect(rest.map((row) => row.name)).toEqual(["Buy B"]);
    expect(topBuyLabel).toContain("9,000");
  });

  it("without prices the filled card carries no TOP BUY badge", () => {
    const { rows } = poster([member("Cap", ["captain"], null), member("Buy A", [], 900000)]);
    const { spotlight } = squadSpotlight(rows, { prices: false });
    expect(spotlight.map((card) => card.badge)).toEqual(["CAPTAIN", null]);
  });

  it("a pre-auction squad is its captain and icon, and nothing else", () => {
    const { rows, topBuyLabel } = poster([
      member("Cap", ["captain"], null),
      member("Icon", ["icon"], null),
    ]);
    const { spotlight, rest } = squadSpotlight(rows, { prices: true });
    expect(spotlight).toHaveLength(2);
    expect(rest).toEqual([]);
    expect(topBuyLabel).toBeNull();
  });

  it("role tags fit a list row", () => {
    expect(roleTagOf("all_rounder")).toBe("AR");
    expect(roleTagOf("wicket_keeper")).toBe("WK");
    expect(roleTagOf(null)).toBe("");
  });
});

describe("seasonTeamColours — every team its own colour", () => {
  it("gives ten teams with no colour ten different colours", () => {
    const teams = Array.from({ length: 10 }, (_, index) => ({
      id: `01TEAM${String(index).padStart(20, "0")}`,
      color: null,
    }));
    const colours = seasonTeamColours(teams);
    expect(new Set(colours.values()).size).toBe(10);
  });

  it("keeps an organizer's colour, and never deals it to another team", () => {
    const colours = seasonTeamColours([
      { id: "01A", color: null },
      { id: "01B", color: "#14b8a6" },
      { id: "01C", color: null },
    ]);
    expect(colours.get("01B")).toBe("#14B8A6");
    expect(colours.get("01A")).not.toBe("#14B8A6");
    expect(colours.get("01C")).not.toBe("#14B8A6");
    expect(colours.get("01A")).not.toBe(colours.get("01C"));
  });

  it("does not move a team's colour when a later team is added", () => {
    const before = seasonTeamColours([
      { id: "01A", color: null },
      { id: "01B", color: null },
    ]);
    const after = seasonTeamColours([
      { id: "01A", color: null },
      { id: "01B", color: null },
      { id: "01C", color: null },
    ]);
    expect(after.get("01A")).toBe(before.get("01A"));
    expect(after.get("01B")).toBe(before.get("01B"));
  });
});
