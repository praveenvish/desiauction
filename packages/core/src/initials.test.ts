import { describe, expect, it } from "vitest";

import { initialsOf, teamInitialsOf } from "./initials";
import {
  buildTeamPoster,
  buildTopBuysPoster,
  crestMark,
  firstNameOf,
  monogramOf,
  shortNameOf,
} from "./poster";

/*
 * QA-N1: the poster badge said "QX" for a team the cockpit crest called "QTT";
 * a 39-letter team was "UU" on the poster and "UM" in the room. One rule now,
 * in core, used by the posters built here and by the web's crests.
 */
describe("teamInitialsOf", () => {
  it("is the first letters of the first two words", () => {
    expect(teamInitialsOf("UX Mumbai Mavericks Cricket Club United")).toBe("UM");
    expect(teamInitialsOf("QA Thane Tuskers Super Long Franchise Name Of The Century XI")).toBe(
      "QT",
    );
  });

  it("keeps whole letters in a Hindi name and takes two from one word", () => {
    expect(teamInitialsOf("क्यूए श्रीराम ज्ञानी")).toBe("कश");
    expect(teamInitialsOf("Thane")).toBe("TH");
  });

  it("prints a short name of up to four graphemes whole", () => {
    expect(teamInitialsOf("Mumbai Mavericks", "mmv")).toBe("MMV");
    expect(teamInitialsOf("Punjab Kings", "PBKS")).toBe("PBKS");
    expect(teamInitialsOf("Royal Challengers", "rcb")).toBe("RCB");
    // A conjunct and an emoji are one grapheme each: never split.
    expect(teamInitialsOf("मुंबई मेवरिक्स", "मुंबई")).toBe("मुंबई");
    expect(teamInitialsOf("Fire Team", "🔥FT")).toBe("🔥FT");
    expect(teamInitialsOf("Mumbai Mavericks", "  ")).toBe("MM");
    expect(teamInitialsOf("—")).toBe("?");
  });

  it("falls back to the name's initials for a longer short name, never a cut word", () => {
    expect(teamInitialsOf("Mumbai Mavericks", "Mumbai")).toBe("MM");
    expect(teamInitialsOf("Thane Tuskers", "Thane XI")).toBe("TT");
  });

  it("is what every poster crest prints for a team", () => {
    const team = "UX Mumbai Mavericks Cricket Club United";
    expect(crestMark(null, team)).toBe("UM");
    expect(crestMark("rcb", "Royal Challengers")).toBe("RCB");
    const poster = buildTeamPoster({
      competitionName: "Demo",
      competitionLogoUrl: null,
      teamName: team,
      teamCrestUrl: null,
      unit: "inr",
      spentPaise: 0,
      pursePaise: 0,
      members: [],
    });
    expect(poster.teamMonogram).toBe("UM");
    const top = buildTopBuysPoster({
      competitionName: "Demo",
      competitionLogoUrl: null,
      count: 3,
      unit: "inr",
      buys: [
        {
          playerName: "Rohit Sharma",
          role: "batter",
          photoUrl: null,
          pricePaise: 100_000,
          teamName: team,
          teamCrestUrl: null,
        },
      ],
    });
    expect(top.rows[0]?.teamMonogram).toBe("UM");
  });
});

describe("initialsOf — one idea of a letter, any script", () => {
  it("a person: first and last word", () => {
    expect(initialsOf("Rohit Sharma")).toBe("RS");
    expect(initialsOf("Rohit Gurunath Sharma")).toBe("RS");
    expect(initialsOf("kapil dev")).toBe("KD");
  });

  it("Hindi: the base letter, never a vowel sign", () => {
    expect(initialsOf("राम कुमार")).toBe("रक");
    expect(initialsOf("रोहित शर्मा")).toBe("रश");
    expect(initialsOf("कमलेश")).toBe("क");
    expect(initialsOf("ऋद्धि सिद्धि")).toBe("ऋस");
  });

  it("a name mixing scripts takes each word's own letter", () => {
    expect(initialsOf("सुरेश Hudda")).toBe("सH");
  });

  it("a club or season: its first two words, and two letters of one word", () => {
    expect(initialsOf("Demo Premier League", { words: "first-two" })).toBe("DP");
    expect(initialsOf("Pune", { words: "first-two", singleWord: 2 })).toBe("PU");
    expect(initialsOf("रघुनाथपुरा", { words: "first-two", singleWord: 2 })).toBe("रघ");
  });

  it("skips punctuation, and gives nothing when there is no letter", () => {
    expect(initialsOf("Demo Cup (settled)")).toBe("DS");
    expect(initialsOf("  ")).toBe("");
    expect(initialsOf("🏏 !!")).toBe("");
  });
});

describe("poster names cut by letters, never mid-letter", () => {
  it("monogramOf: Hindi names get letters, not '?'", () => {
    expect(monogramOf("कमलेश")).toBe("क");
    expect(monogramOf("सुरेश कुमार")).toBe("सक");
    expect(monogramOf("")).toBe("?");
  });

  it("firstNameOf keeps a vowel sign with its letter when it cuts", () => {
    // 11 letters; the cut keeps 9 and adds "…", and every kept letter is whole.
    const cut = firstNameOf("रघुनाथपुराकेदारनाथ");
    expect(cut.endsWith("…")).toBe(true);
    const kept = cut.slice(0, -1);
    expect(/[ा-्]$/u.test(kept) || /[क-ह]$/u.test(kept)).toBe(true);
    expect(/्$/u.test(kept)).toBe(false);
  });

  it("shortNameOf: a Hindi surname becomes its letter", () => {
    expect(shortNameOf("दिनेश कुमार")).toBe("दिनेश क.");
  });

  it("a squad row's circle matches its label's script", () => {
    const poster = buildTeamPoster({
      competitionName: "BPL-4",
      competitionLogoUrl: null,
      teamName: "आशापुरा इलेवन",
      teamCrestUrl: null,
      unit: "inr",
      spentPaise: 0,
      pursePaise: 0,
      members: [
        {
          name: "हितेश Sharma",
          role: "batter",
          pricePaise: null,
          marks: ["captain"],
          photoUrl: null,
        },
      ],
    });
    const row = JSON.stringify(poster);
    expect(row).toContain('"monogram":"हS"');
  });
});
