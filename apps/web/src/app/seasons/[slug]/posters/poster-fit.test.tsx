import {
  buildPlayerPoster,
  buildTeamPoster,
  buildTopBuysPoster,
  POSTER_SIZES,
  POSTER_THEMES,
  type PosterSize,
  type PosterTheme,
} from "@desiauction/core";
import { describe, expect, it } from "vitest";

import { imageResponse } from "../../../../server/image-text/image-response";
import { renderPlayerPoster, renderTeamPoster, renderTopBuysPoster } from "./poster-card";
import { posterFonts } from "./poster-fonts";
import type { PosterRenderOptions } from "./poster-kit";
import { estimateTextWidth } from "./poster-layout";
import { cutLine } from "./poster-player";
import { fitText, linesAt } from "./poster-stadium";

/*
 * UX-08: a long name shrinks on one line, then wraps to two, then — only past
 * that — is cut with "…". Never larger than a shorter name, never three lines,
 * never off the edge of its box.
 */

const SPACED = "Venkatanarasimha Raju Subramaniam Iyer K"; // 40 letters
const UNSPACED = "Venkatanarasimharajuvaripetasubramaniamk"; // 40 letters, no space
const THREE_LONG = "Venkatanarasimha Rajuvaripeta Subramanya"; // 40 letters

describe("fitText", () => {
  const room = 900;
  const max = 120;
  const oneLineMin = 72;
  const min = 48;

  it("keeps a short name on one line at full size", () => {
    expect(fitText("Rohit Sharma", room, max, oneLineMin, min)).toEqual({
      size: max,
      text: "Rohit Sharma",
    });
  });

  it("never draws a longer name larger than a shorter one", () => {
    const sizes = [
      "Venkatesh Prasad", // 16
      "Venkatesh Prasadkr", // 18
      "Venkatesh Prasadkuma", // 20
      "Venkatesh Prasadkumar", // 21
      SPACED,
      THREE_LONG,
    ].map((name) => fitText(name, room, max, oneLineMin, min).size);
    for (let i = 1; i < sizes.length; i += 1) {
      expect(sizes[i]).toBeLessThanOrEqual(sizes[i - 1] ?? 0);
    }
  });

  it("wraps to two lines at most, packed word by word", () => {
    for (const name of [SPACED, THREE_LONG]) {
      const fit = fitText(name, room, max, oneLineMin, min);
      expect(linesAt(fit.text, room, fit.size)).toBeLessThanOrEqual(2);
    }
  });

  it("cuts a name with no space to the box, with an ellipsis", () => {
    const fit = fitText(UNSPACED, 600, max, oneLineMin, min);
    expect(fit.size).toBe(min);
    expect(fit.text.endsWith("…")).toBe(true);
    expect(estimateTextWidth(fit.text, fit.size)).toBeLessThanOrEqual(600);
  });

  it("a word wider than the line cannot wrap", () => {
    expect(linesAt(UNSPACED, 100, 48)).toBe(Number.POSITIVE_INFINITY);
  });

  it("cuts a one-word surname to the card", () => {
    const line = cutLine(UNSPACED.toUpperCase(), 500, 0.56, 64);
    expect(line.endsWith("…")).toBe(true);
    expect(line.length * 0.56 * 64).toBeLessThanOrEqual(500 + 64);
  });
});

function options(theme: PosterTheme, size: PosterSize): PosterRenderOptions {
  return {
    theme,
    size,
    showBranding: true,
    brandMarkSrc: null,
    prices: true,
    sponsor: null,
    shareUrl: null,
  };
}

async function draw(element: React.ReactElement, size: PosterSize): Promise<Buffer> {
  const response = await imageResponse(element, {
    ...POSTER_SIZES[size],
    fonts: await posterFonts(),
  });
  return Buffer.from(await response.arrayBuffer());
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const LONG_TEAM = "Mumbai Mavericks Cricket Club United XI";

describe("long names draw on every player theme", () => {
  for (const theme of ["stadium", "broadcast", "scorecard", "floodlight"] as const) {
    for (const name of [SPACED, UNSPACED, THREE_LONG]) {
      it(`${theme}: ${name}`, async () => {
        const model = buildPlayerPoster({
          playerName: name,
          number: "R12",
          role: "batter",
          photoUrl: null,
          outcome: "sold",
          pricePaise: 1_250_000,
          teamName: LONG_TEAM,
          teamShortName: "MMCU",
          teamCrestUrl: null,
          competitionName: "Demo Premier League",
          competitionLogoUrl: null,
          unit: "inr",
        });
        expect(model.teamMonogram).toBe("MMCU");
        const png = await draw(renderPlayerPoster(model, options(theme, "portrait")), "portrait");
        expect(png.subarray(0, 4).equals(PNG)).toBe(true);
      }, 60_000);
    }
  }

  it("draws a long team on the squad sheet and the top buys", async () => {
    const team = buildTeamPoster({
      competitionName: "Demo Premier League",
      competitionLogoUrl: null,
      teamName: LONG_TEAM,
      teamShortName: "PBKS",
      teamCrestUrl: null,
      unit: "inr",
      spentPaise: 0,
      pursePaise: 0,
      members: [],
    });
    expect(team.teamMonogram).toBe("PBKS");
    const top = buildTopBuysPoster({
      competitionName: "Demo Premier League",
      competitionLogoUrl: null,
      count: 3,
      unit: "inr",
      buys: [
        {
          playerName: SPACED,
          role: "batter",
          photoUrl: null,
          pricePaise: 100_000,
          teamName: LONG_TEAM,
          teamShortName: "PBKS",
          teamCrestUrl: null,
        },
      ],
    });
    expect(top.rows[0]?.teamMonogram).toBe("PBKS");
    expect(top.rows[0]?.teamName).toBe(LONG_TEAM);
    expect(POSTER_THEMES).toContain("stadium");
    for (const theme of ["stadium", "broadcast", "scorecard"] as const) {
      const sheet = await draw(renderTeamPoster(team, options(theme, "portrait")), "portrait");
      expect(sheet.subarray(0, 4).equals(PNG)).toBe(true);
      const buys = await draw(renderTopBuysPoster(top, options(theme, "square")), "square");
      expect(buys.subarray(0, 4).equals(PNG)).toBe(true);
    }
  }, 120_000);
});
