import { crestMark } from "@desiauction/core";
import { describe, expect, it } from "vitest";

import { teamInitials } from "./team-initials";

describe("teamInitials", () => {
  it("is the first letters of the first two words", () => {
    expect(teamInitials("Mumbai Mavericks Cricket Club United")).toBe("MM");
    expect(teamInitials("QA Thane Tuskers Super Long Franchise Name Of The Century XI")).toBe("QT");
  });

  it("keeps whole letters in a Hindi name", () => {
    expect(teamInitials("क्यूए श्रीराम ज्ञानी")).toBe("कश");
  });

  it("takes two letters from a one-word name", () => {
    expect(teamInitials("Thane")).toBe("TH");
  });

  it("prints the organizer's short name as itself", () => {
    expect(teamInitials("Mumbai Mavericks", "mmv")).toBe("MMV");
    expect(teamInitials("Mumbai Mavericks", "  ")).toBe("MM");
  });

  it("prints a short name of up to four letters whole, falls back past that", () => {
    expect(teamInitials("Thane Tuskers", "TTSK")).toBe("TTSK");
    expect(teamInitials("Mumbai Mavericks", "Mumbai")).toBe("MM");
  });

  it("never returns an empty badge", () => {
    expect(teamInitials("—")).toBe("?");
  });

  // QA-N1: the posters core builds and the web's crests print the same letters.
  it("agrees with the core poster monogram for every team", () => {
    const teams: [string, string | null][] = [
      ["UX Mumbai Mavericks Cricket Club United", null],
      ["QA Thane Tuskers Super Long Franchise Name Of The Century XI", null],
      ["क्यूए श्रीराम ज्ञानी", null],
      ["Thane", null],
      ["Royal Challengers", "rcbx"],
      ["Punjab Kings", "PBKS"],
      ["Mumbai Mavericks", "Mumbai"],
      ["मुंबई मेवरिक्स", "मुंबई"],
      ["Fire Team", "🔥FT"],
      ["Fire Team", "🔥🔥🔥🔥🔥"],
      ["Mumbai Mavericks", "  "],
    ];
    for (const [name, short] of teams) {
      expect(crestMark(short, name)).toBe(teamInitials(name, short));
    }
  });
});
