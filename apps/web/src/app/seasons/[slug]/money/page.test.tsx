import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PROD-08 (audit C review): a rupee season's money page, for somebody without
 * the money role. The club's OWNER is shown the way to give it to themselves;
 * staff, a member of another club and a stranger get the 404 — and on the
 * owner's screen no money is read at all.
 */
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  member: vi.fn(),
  roles: vi.fn(),
  unit: vi.fn(),
  console: vi.fn(),
  night: vi.fn(),
  panel: vi.fn(() => null),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("../../../../server/auth/actions", () => ({ currentSession: mocks.session }));
vi.mock("../../../../server/competition/resolve", () => ({
  resolveMemberCompetition: mocks.member,
}));
vi.mock("../../../../server/roles/roles", () => ({ rolesOf: mocks.roles }));
vi.mock("../../../../server/competition/season-unit", () => ({ seasonUnit: mocks.unit }));
vi.mock("../../../../server/settlement/actions", () => ({ settlementConsole: mocks.console }));
vi.mock("../../../../components/team/squads-by-spend", () => ({
  SquadsBySpend: () => null,
  spendNightOf: mocks.night,
}));
vi.mock("./money-panel", () => ({ MoneyPanel: mocks.panel }));

import MoneyPage from "./page";

const SLUG = "bpl-4-ab12";
const CLUB = { orgId: "org-bpl", name: "Bandra Premier", slug: "bandra-premier" };

function page() {
  return MoneyPage({ params: Promise.resolve({ slug: SLUG }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.unit.mockResolvedValue("inr");
  // Without `settlement.view` the console is absent, for everyone below.
  mocks.console.mockResolvedValue(null);
  mocks.session.mockResolvedValue({ personId: "reader" });
  mocks.member.mockResolvedValue({ id: "season", orgId: CLUB.orgId });
  mocks.roles.mockResolvedValue({ organizes: [] });
});

describe("the season money page without the money role (PROD-08)", () => {
  it("shows the club's owner the way to the money role, and reads no money", async () => {
    mocks.roles.mockResolvedValue({ organizes: [{ ...CLUB, level: "owner" }] });
    const html = renderToStaticMarkup(await page());
    expect(html).toContain("Give yourself the money role");
    expect(html).toContain(`href="/org/${CLUB.slug}#money"`);
    expect(mocks.night).not.toHaveBeenCalled();
    expect(mocks.panel).not.toHaveBeenCalled();
    expect(html).not.toContain("₹");
  });

  it("gives the club's staff the 404", async () => {
    mocks.roles.mockResolvedValue({ organizes: [{ ...CLUB, level: "staff" }] });
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("gives the owner of another club the 404", async () => {
    mocks.member.mockResolvedValue(null);
    mocks.roles.mockResolvedValue({
      organizes: [{ orgId: "org-other", name: "Other", slug: "other", level: "owner" }],
    });
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("gives a stranger the 404", async () => {
    mocks.session.mockResolvedValue(null);
    mocks.member.mockResolvedValue(null);
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.roles).not.toHaveBeenCalled();
  });
});
