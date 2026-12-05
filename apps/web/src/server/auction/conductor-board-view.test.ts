// THE SIGNED-IN BOARD'S GATE (audit B2 review): only the person who conducts
// this auction gets the conductor's ticket, purses included. A guest, a
// signed-in stranger and a team owner all get null here, so the board page
// falls through to the sealed public/member view.
import { DEFAULT_AUCTION_CONFIG } from "@desiauction/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

let session: { personId: string } | null = null;
let gate: unknown = null;
const gateCalls: string[] = [];

vi.mock("../auth/actions", () => ({
  currentSession: () => Promise.resolve(session),
}));
vi.mock("./live-actions", () => ({
  auctionMemberGate: (slug: string) => {
    gateCalls.push(slug);
    return Promise.resolve(gate);
  },
  liveGate: () => Promise.resolve(null),
}));
vi.mock("../db", () => ({ dbHandle: {}, systemDb: {} }));
vi.mock("../media", () => ({ storage: { readUrl: (key: string) => key } }));
vi.mock("./engine-reads", () => ({}));
vi.mock("./owner-acceptances", () => ({}));
// The ticket names its audience: null is the full (conductor) purse ticket,
// a list is "these teams' money only".
vi.mock("./engine-client", () => ({
  engineWsUrl: (auctionId: string, teams: readonly string[] | null) =>
    teams === null ? `ws://${auctionId}/full` : `ws://${auctionId}/teams:${teams.join(",")}`,
}));
// The reads inside the gate's tenant boundary: an empty night.
vi.mock("@desiauction/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@desiauction/db")>()),
  withTenantDb: () => Promise.resolve([[], [], [], {}, [{ name: "Club" }]]),
}));

const { conductorBoardView } = await import("./conduct-actions");

function gateFor(canConduct: boolean, myTeamIds: string[]) {
  return {
    personId: "p1",
    canConduct,
    myTeamIds,
    competition: {
      id: "c1",
      orgId: "o1",
      name: "League",
      slug: "league",
      sport: "cricket",
      location: "Malad",
    },
    auction: { id: "a1", name: "Night", status: "live", config: DEFAULT_AUCTION_CONFIG },
  };
}

beforeEach(() => {
  session = null;
  gate = null;
  gateCalls.length = 0;
});

describe("conductorBoardView", () => {
  it("is null for a guest, without even resolving the season", async () => {
    expect(await conductorBoardView("league")).toBeNull();
    expect(gateCalls).toEqual([]);
  });

  it("is null for a signed-in person who is not a member", async () => {
    session = { personId: "p1" };
    gate = null;
    expect(await conductorBoardView("league")).toBeNull();
  });

  it("is null for a team owner: the board stays sealed for them", async () => {
    session = { personId: "p1" };
    gate = gateFor(false, ["t1"]);
    expect(await conductorBoardView("league")).toBeNull();
  });

  it("gives the conductor the full purse ticket", async () => {
    session = { personId: "p1" };
    gate = gateFor(true, []);
    const view = await conductorBoardView("league");
    expect(view?.wsUrl).toBe("ws://a1/full");
    expect(view?.orgName).toBe("Club");
  });
});
