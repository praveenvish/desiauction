import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ImportNotices } from "./import-notices";

/*
 * Audit QA-03: one file with "QA Aditya Sharma" twice (once with a phone, once
 * without) made two players and two lots, and the preview said nothing.
 */
describe("ImportNotices — the same name twice in one file", () => {
  const base = {
    placeholders: [],
    flagged: [],
    withoutPhone: 0,
    withoutRole: 0,
    realPhones: [],
    onRealPhones: () => undefined,
  };

  it("names each repeated player and the rows that carry them", () => {
    const html = renderToStaticMarkup(
      <ImportNotices
        {...base}
        repeatedNames={[
          { name: "Aditya Sharma", lines: [2, 4] },
          { name: "Amit Singh", lines: [5, 6, 9] },
        ]}
      />,
    );
    expect(html).toContain('data-testid="import-repeated-names"');
    expect(html).toContain("2 names appear more than once");
    expect(html).toContain("Aditya Sharma");
    expect(html).toContain("rows 2 and 4");
    expect(html).toContain("rows 5, 6 and 9");
  });

  it("says nothing when every name is different", () => {
    const html = renderToStaticMarkup(<ImportNotices {...base} />);
    expect(html).not.toContain("import-repeated-names");
  });
});
