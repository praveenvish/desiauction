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

  it("falls back to the initials when the short name is too long for a badge", () => {
    expect(teamInitials("Mumbai Mavericks", "Mumbai")).toBe("MM");
    expect(teamInitials("Thane Tuskers", "TTSK")).toBe("TT");
  });

  it("never returns an empty badge", () => {
    expect(teamInitials("—")).toBe("?");
  });
});
