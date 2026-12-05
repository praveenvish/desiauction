import {
  AnnouncerProvider,
  ButtonLink,
  EmptyState,
  ErrorState,
  ToastProvider,
} from "@desiauction/ui";
import { notFound } from "next/navigation";

import { currentSession } from "../../../../server/auth/actions";
import { resolveMemberCompetition } from "../../../../server/competition/resolve";
import { rolesOf } from "../../../../server/roles/roles";
import { seasonUnit } from "../../../../server/competition/season-unit";
import { settlementConsole } from "../../../../server/settlement/actions";
import { SquadsBySpend, spendNightOf } from "../../../../components/team/squads-by-spend";
import { MoneyPanel } from "./money-panel";
import "../../seasons.css";
import "../_tabs/tabs.css";
import "./money.css";
import "./season-money.css";

export const metadata = { title: "Money" };

/**
 * PX-7 E1 — the Settlement console.
 *
 * `settlementConsole` returns null for a non-member AND for a member without
 * `settlement.view`: the books are not "locked" to someone who lacks the grant,
 * they are absent. notFound() is therefore the correct response to both — the
 * screen never confirms that money it may not see exists.
 */
/** The season's club, when this person owns it (`org:owner` issues grants). */
async function ownedClubOf(
  personId: string,
  slug: string,
): Promise<{ name: string; slug: string } | null> {
  const competition = await resolveMemberCompetition(personId, slug);
  if (competition === null) {
    return null;
  }
  const roles = await rolesOf(personId);
  const club = roles.organizes.find(
    (entry) => entry.orgId === competition.orgId && entry.level === "owner",
  );
  return club === undefined ? null : { name: club.name, slug: club.slug };
}

export default async function MoneyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [view, unit, session] = await Promise.all([
    settlementConsole(slug),
    seasonUnit(slug),
    currentSession(),
  ]);
  // A points season has no books to keep private, so a MEMBER without the
  // money grant is told what the season ran on — in the console, as /money
  // says it — instead of being dropped onto the marketing 404. Everyone else
  // (and every rupee season without the grant) still gets the 404: existence
  // privacy is about the books, and a points season has none.
  const pointsMember =
    unit === "points" &&
    view === null &&
    session !== null &&
    (await resolveMemberCompetition(session.personId, slug)) !== null;
  if (view === null && !pointsMember) {
    // PROD-08: the club's OWNER may read that these books exist — they can
    // grant themselves the money role — so they get the way to it, not the
    // 404 that tells them to "ask the club's owner".
    const ownerClub = session === null ? null : await ownedClubOf(session.personId, slug);
    if (ownerClub === null) {
      notFound();
    }
    return (
      <main className="registrations-dash">
        <ErrorState
          headingLevel={1}
          title="Give yourself the money role"
          description={`Settlement needs ${ownerClub.name}'s money role — a separate key from running seasons. You own this club, so you can give it to yourself.`}
          actions={
            <ButtonLink href={`/org/${ownerClub.slug}#money`} data-testid="season-money-grant">
              Open Money &amp; roles
            </ButtonLink>
          }
        />
      </main>
    );
  }
  if (unit === "points") {
    // A points season (0091) never has books: the tab is gone from its strip
    // and every settlement command refuses. An old link or a bookmark lands
    // here and is told why, rather than shown an empty console that invites
    // opening a case.
    /* The points summary /money already draws (round 5A): what each team
       spent of its purse. It replaces the lone "See the squads" button — the
       block carries the same door. */
    const night = await spendNightOf(slug, "This season");
    return (
      <main className="registrations-dash">
        <div className="dash-stack money-stack">
          <EmptyState
            headingLevel={2}
            size={night !== null ? "compact" : "default"}
            title="Nothing to settle"
            description="This is a points season — the purses and prices are points, and no money changes hands. Registration fees, if any, are kept on the Players tab."
            {...(night === null
              ? {
                  action: (
                    <ButtonLink href={`/seasons/${slug}/teams`} variant="secondary" size="sm">
                      See the squads
                    </ButtonLink>
                  ),
                }
              : {})}
            data-testid="points-no-settlement"
          />
          {night !== null ? (
            <SquadsBySpend
              night={night}
              testId="season-money-spend"
              description="The points each team spent of its purse, and its top buy"
            />
          ) : null}
        </div>
      </main>
    );
  }
  if (view === null) {
    notFound();
  }
  return (
    /* The toast region is polite by design and queues. A REFUSED money command
       needs the assertive channel, which lives on the announcer. */
    <ToastProvider>
      <AnnouncerProvider>
        <main className="registrations-dash">
          <div className="dash-stack money-stack">
            <div className="st-head">
              <p className="st-head-lede">Settlement — what was owed, what came in, what closed.</p>
            </div>
            <MoneyPanel slug={slug} console={view} />
          </div>
        </main>
      </AnnouncerProvider>
    </ToastProvider>
  );
}
