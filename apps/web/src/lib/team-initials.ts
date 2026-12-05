import { initialsOf } from "@desiauction/core/initials";

/**
 * A TEAM'S LETTERS, the same on every surface (QA-N1).
 *
 * The cockpit crest took the first letter of three words ("QTT"), the board the
 * same, the season tabs two words, and the posters two words or the core
 * monogram — so one franchise wore three different badges across one night.
 * One rule now: the organizer's short name when they set one that fits a
 * badge (three characters at most), otherwise the first letters of the first
 * two words, cut on letters rather than code units so a Hindi name keeps whole
 * letters. A longer short name ("MUMBAI") falls back to the initials rather
 * than being cut to "MUM" — the season tabs' rule before QA-N1 (audit B
 * review).
 */
export function teamInitials(name: string, short?: string | null): string {
  const trimmed = short?.trim() ?? "";
  // Counted in letters (grapheme clusters), so a Hindi short name is judged
  // by what it shows, not by its code points.
  const letters = Array.from(new Intl.Segmenter().segment(trimmed)).length;
  if (trimmed !== "" && letters <= 3) {
    return trimmed.toUpperCase();
  }
  return initialsOf(name, { words: "first-two", singleWord: 2 }) || "?";
}
