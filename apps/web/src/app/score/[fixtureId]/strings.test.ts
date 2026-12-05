import { describe, expect, it } from "vitest";

import { strings } from "./strings";

/*
 * UX-10 (audit C review): a Hindi pad is Hindi throughout. A Hindi value equal
 * to its English one is an untranslated string — unless it is only numerals or
 * a proper noun, which stay as they are.
 */
const SAME_IN_BOTH: ReadonlySet<string> = new Set([]);

describe("the scoring pad's Hindi words", () => {
  it("has every English key", () => {
    expect(Object.keys(strings.hi).sort()).toEqual(Object.keys(strings.en).sort());
  });

  it("translates every value except numerals and proper nouns", () => {
    const en: Readonly<Record<string, string>> = strings.en;
    const hi: Readonly<Record<string, string>> = strings.hi;
    const untranslated = Object.keys(en).filter(
      (key) =>
        hi[key] === en[key] && !/^[\d\s.,/:-]*$/.test(en[key] ?? "") && !SAME_IN_BOTH.has(key),
    );
    expect(untranslated).toEqual([]);
  });
});
