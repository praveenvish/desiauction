import { initialsOf } from "@desiauction/core/initials";

/**
 * A TEAM'S LETTERS, the same on every surface (QA-N1).
 *
 * The cockpit crest took the first letter of three words ("QTT"), the board the
 * same, the season tabs two words, and the posters two words or the core
 * monogram — so one franchise wore three different badges across one night.
 * One rule now: the organizer's short name when they set one (its first three
 * characters), otherwise the first letters of the first two words, cut on
 * letters rather than code units so a Hindi name keeps whole letters.
 */
export function teamInitials(name: string, short?: string | null): string {
  const trimmed = short?.trim() ?? "";
  if (trimmed !== "") {
    return trimmed.slice(0, 3).toUpperCase();
  }
  return initialsOf(name, { words: "first-two", singleWord: 2 }) || "?";
}
