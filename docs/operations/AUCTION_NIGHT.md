# Auction night — one page (print it)

For the person on call at 8 pm when something breaks. Plain steps, production
only. Lines marked **(not verified on the host)** were written from the repo and
have not yet been typed on the real machine — try them in a quiet week first.

## Before the night

- **Do not deploy** from two hours before the auction until it is completed.
  The deploy refuses on its own while an auction is live, starts within two
  hours, or is scheduled with no start time — do not use `deploy_anyway`.
- No database maintenance during the night.
- Have this page, the organiser's phone number and the hPanel login to hand.

## Connect

```sh
ssh da-vps                                   # alias in your ~/.ssh/config
cd /srv/apps/desiauction/production          # every command below runs here
```

If `cd` is refused (the folder belongs to `deploy`), wrap each command:
`sudo sh -c 'cd /srv/apps/desiauction/production && docker compose ps'`
**(not verified on the host)**.

If SSH itself fails: hPanel → VPS → **Web console** (ops/host/README.md).

## See what is running

```sh
docker compose ps                            # every service should be "Up"/"healthy" (not verified on the host)
docker compose logs --tail 100 engine        # the engine's last lines
docker compose logs --tail 100 web
```

In a browser: `/admin/live` shows each live room and calls out engine trouble
in words. For logs and alerts, the Grafana tunnel: `ssh -L 3001:localhost:3001 da-vps`,
then <http://localhost:3001>.

## The engine stopped, froze or keeps restarting

Docker restarts a dead engine and autoheal restarts a stuck one, usually
within a minute. If it does not come back:

```sh
docker compose up -d --no-deps --force-recreate engine
```

Safe at any time: the engine rebuilds every auction from its event log. Then
check `docker compose ps` again and `/admin/live`. If it keeps dying, look for
memory kills: `sudo journalctl -k --since "-1h" | grep -i -E "oom|killed process"`.

## The auctioneer's screen says "Reconnecting"

Tell the auctioneer, in this order:

1. **Do not open the next player.**
2. When the screen comes back, if a player now shows as SOLD that nobody
   gavelled (the clock ran out while the engine was away), press **Undo last
   result** on the cockpit, then run that player again. Undo works only until
   the next player is opened.
3. Once the engine fix for this case (audit 2026-12, decision D1) is deployed,
   the auction comes back **PAUSED** instead: check the current player, then
   resume. Until that fix is on production, step 2 applies.

## The engine halted an auction

The room says so on `/admin/live`. The organiser presses **Recover engine**
on the cockpit; see [docs/auction/RUNBOOKS.md](../auction/RUNBOOKS.md) §3 for what
each halt means. A `sequence_gap` halt cannot be recovered: stop and escalate.

## The website is down but the engine is up

```sh
docker compose logs --tail 100 web
docker compose up -d web
```

## Sign-in codes are not arriving

Production sign-in is by email. Owners should sign in, accept and claim their
paddle **before** the night, so a code problem at 8 pm touches as few people as
possible. If codes fail now: `docker compose logs --tail 100 web | grep
auth.otp_send_failed` for the provider's reason, and ask the person to check
spam. Three failures in ten minutes page (`da-otp-send-failed`, ALERTS.md row
10). Someone told "Too many codes": a platform admin opens **/admin/people →
Clear sign-in code limit**, types their email or number and a reason, and they
can ask for a new code at once. If owners still cannot get in, switch to paper
(below).

## The disk is full

[ALERTS.md](ALERTS.md) §8: `docker system df`, then
`docker image prune -a --filter "until=168h"`. **Never delete WAL by hand.**

## The host is dead — fall back to paper

If the host does not answer SSH or the web console within 15 minutes, do not
wait for it: run the rest of the auction on paper (player, team, price). When
the site is back, the organiser enters the results by hand on the season's
**Teams** tab ("Bought in auction" per team, then **Publish teams**). Rebuilding
the host is [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) "Host or region loss" —
a next-day job, not an 8 pm one.

## After the night

Note what broke, when, and what you typed. If an engine restart happened during
a live auction, the `da-engine-restart-live` alert should have paged — if it did
not, say so.
