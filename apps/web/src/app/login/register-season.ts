import { safeNext } from "../../server/auth/redirect";
import { publicCompetitionBySlug } from "../../server/competition/resolve";
import { isRegisterNext } from "../../lib/start-intent";

/**
 * WHICH LEAGUE A REGISTRATION LINK IS FOR (audit 2026-12, PROD-07, founder D5).
 *
 * A private season's registration link sends a signed-out player to
 * `/login?next=/seasons/<slug>/register`, and the sign-in page used to say
 * "Register to play" without naming the league — so the link posted in the
 * WhatsApp group landed on an unbranded form. The founder's ruling: the
 * league's name may be shown to someone holding a live registration link.
 *
 * The name is read HERE, on the server, from the slug inside the
 * already-validated `next` path. Nothing on the URL is ever displayed: a
 * `?name=` (or any other parameter) is not read at all, so the page cannot be
 * made to print text of a stranger's choosing.
 *
 * Disclosure is the season's NAME ONLY, and only while registration is open.
 * An unknown slug and a season not taking registrations both return null, so
 * the page reads exactly as before. That stays inside what the register page
 * already tells any signed-in stranger (it names every existing season); the
 * club, dates, fees and counts are not shown, because that page does not show
 * them to a stranger either.
 */
export async function registrationSeasonName(next: string | undefined): Promise<string | null> {
  // Same gate the redirect itself uses: a `next` safeNext would rewrite is
  // not a registration link, whatever it looks like.
  if (next === undefined || safeNext(next) !== next || !isRegisterNext(next)) {
    return null;
  }
  const slug = /^\/seasons\/([^/?#]+)\/register/.exec(next)?.[1];
  if (slug === undefined) {
    return null;
  }
  const season = await publicCompetitionBySlug(slug);
  return season !== null && season.status === "registration_open" ? season.name : null;
}
