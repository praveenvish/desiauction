import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { env } from "../../../../../env";
import {
  conductorBoardView,
  publicSpectatorView,
  spectatorView,
} from "../../../../../server/auction/conduct-actions";
import { BoardPanel } from "./board-panel";
import "../auction.css";
import "./board.css";

// Public live board (PX-6 lineage): a standings-first scoreboard for a venue
// screen or a public share link — team purses, squads, spend, top buys and
// recent sales, all derived from the SAME read-only, spectator-safe snapshot as
// /spectate. Where spectate is the ceremony (one lot, huge), the board is the
// economy at a glance. Rendered "bare" (nav.ts); no commands, no owner data.
export const metadata: Metadata = {
  title: "Live board",
  robots: { index: false, follow: false },
};

export default async function BoardPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // The organizer's (or auctioneer's) own projector shows every purse; the
  // public link keeps them sealed (UX-02, founder decision D2).
  const view =
    (await conductorBoardView(slug)) ??
    (await publicSpectatorView(slug)) ??
    (await spectatorView(slug));
  if (view === null) {
    notFound();
  }
  return (
    // A `bare` shell renders no chrome at all, so this page owned no landmark:
    // the whole projector board was floating outside any region axe could name.
    <main>
      {/* `orgName` and `location` were already on SpectatorView and this page
          simply dropped them, so a photograph of the projector six months later
          had nothing on it naming whose night it was or where.
          `lotMedia` — the player's face and registration number — rides BESIDE
          the snapshot rather than on it: the engine hashes the snapshot to
          prove its fold is deterministic, and a URL signed at read would move
          those bytes. It is keyed by lot id and joined on the client against
          the live `currentLot`. */}
      <BoardPanel
        roles={view.roles}
        wsUrl={view.wsUrl}
        resolved={view.resolved}
        auctionName={view.auctionName}
        competitionName={view.competitionName}
        orgName={view.orgName}
        location={view.location}
        watchUrl={`${env.PUBLIC_BASE_URL}/c/${slug}`.replace(/^https?:\/\//, "")}
        teamIdentities={view.teams}
        lotMedia={view.lotMedia}
        pursePerTeam={view.rules.pursePerTeam}
        settledStatus={view.auctionStatus}
        preSignedByTeam={view.preSigned.reduce<Record<string, number>>((counts, player) => {
          counts[player.teamId] = (counts[player.teamId] ?? 0) + 1;
          return counts;
        }, {})}
      />
    </main>
  );
}
