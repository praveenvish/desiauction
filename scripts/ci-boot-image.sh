#!/usr/bin/env bash
# BOOT AN IMAGE CI JUST BUILT, AND WAIT UNTIL IT IS READY (audit 2026-12, OPS-09).
#
# CI built every image and threw it away, so an image that crashed at start
# passed CI and was first started in production. It happened on 2026-10-22: the
# `live` image could not find `ulidx`, crash-looped on the host, and production
# ran half-swapped for hours behind a green CI. This starts the image against
# the CI job's Postgres service and waits for the same signal the deploy waits
# for: /readyz for the three servers, "started and still running" for the
# runner (no port), a migration run for the migrator, and the archive settings
# live for the database.
#
# The env is the least each service needs to boot. ALLOW_INSECURE_LOCAL_PRODUCTION
# is the services' own escape for "a production build in a non-production
# context" (no Sentry project, no proxy): it skips only the serving checks, and
# it is never set on the host (the preflight refuses it there).
#
#   bash scripts/ci-boot-image.sh <web|engine|live|finops-runner|migrator|db> <image>
#
# Needs: Docker, curl, the job's Postgres on 127.0.0.1:5433 (owner
# desiauction/desiauction), migrated, with the five roles created
# (ops/db/create-app-role.sql, live_password 'ci-live') for `live`.
set -euo pipefail

name="${1:?service name}"
image="${2:?image}"
DB="127.0.0.1:5433/desiauction"
OWNER="postgres://desiauction:desiauction@${DB}"
CID=""

cleanup() {
  if [ -n "$CID" ]; then docker rm -f "$CID" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

fail() {
  echo "::error::image ${name}: $*"
  if [ -n "$CID" ]; then
    echo "--- last lines of the container's log"
    docker logs --tail 80 "$CID" 2>&1 || true
  fi
  exit 1
}

start() { # docker run options...
  CID="$(docker run -d --network host "$@" "$image")"
}

running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$CID" 2>/dev/null)" = "true" ]
}

# Poll until <check> succeeds; fail if the container exits first or time runs out.
wait_for() { # seconds description command...
  local seconds="$1" what="$2" deadline
  shift 2
  deadline=$(($(date +%s) + seconds))
  until "$@" >/dev/null 2>&1; do
    if ! running; then
      fail "exited before ${what} (exit code $(docker inspect -f '{{.State.ExitCode}}' "$CID"))"
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      fail "not ${what} after ${seconds}s"
    fi
    sleep 2
  done
  echo "image ${name}: ${what}"
}

case "$name" in
  web)
    start -e DATABASE_URL="$OWNER" -e ALLOW_INSECURE_LOCAL_PRODUCTION=1 -e PORT=3000
    wait_for 120 "ready (/readyz 200)" curl -fsS http://127.0.0.1:3000/readyz
    ;;
  engine)
    start -e DATABASE_URL="$OWNER" -e ALLOW_INSECURE_LOCAL_PRODUCTION=1 -e PORT=4000 \
      -e ENGINE_SECRET=ci-boot-only-engine-secret-0123456789abcdef \
      -e ENGINE_ALLOWED_ORIGINS=http://localhost
    wait_for 120 "ready (/readyz 200)" curl -fsS http://127.0.0.1:4000/readyz
    ;;
  live)
    # Live refuses any role but its own (apps/live/src/env.ts).
    start -e LIVE_DATABASE_URL="postgres://desiauction_live:ci-live@${DB}" -e PORT=4100 \
      -e LIVE_ALLOWED_ORIGINS=http://localhost
    wait_for 120 "ready (/readyz 200)" curl -fsS http://127.0.0.1:4100/readyz
    ;;
  finops-runner)
    # No port: its boot line, then still running a while later. A production
    # runner refuses the filesystem store, so it is given a bucket it never
    # needs to reach while there is no work.
    start -e DATABASE_URL="$OWNER" -e ALLOW_INSECURE_LOCAL_PRODUCTION=1 \
      -e FINOPS_ARTIFACT_STORE=bucket -e FINOPS_S3_ENDPOINT=http://127.0.0.1:9 \
      -e FINOPS_S3_REGION=us-east-1 -e FINOPS_S3_BUCKET=ci-boot \
      -e FINOPS_S3_ACCESS_KEY_ID=ci-boot -e FINOPS_S3_SECRET_ACCESS_KEY=ci-boot-secret
    wait_for 60 "started" sh -c "docker logs '$CID' 2>&1 | grep -q 'finops-runner started'"
    sleep 15
    running || fail "stopped within 15s of starting"
    echo "image ${name}: still running 15s after start"
    ;;
  migrator)
    # Its ready signal is doing its job: both migration sets onto an empty
    # database, then the freeze check, which must answer "clear" there.
    docker run --rm --network host -e DATABASE_URL="$OWNER" "$image" migrate \
      || fail "migrate failed"
    docker run --rm --network host -e DATABASE_URL="$OWNER" "$image" live-window \
      || fail "live-window did not answer clear on an empty database"
    echo "image ${name}: migrate and live-window ran"
    ;;
  db)
    # Its own server, not the job's: with the real conf.d mounted, ready means
    # the archive settings are live (they arrive through the initdb include,
    # after a first temporary server that answers pg_isready too early).
    CID="$(docker run -d -e POSTGRES_PASSWORD=ci-boot \
      -v "${GITHUB_WORKSPACE:-$PWD}/ops/deploy/postgresql.conf.d:/etc/postgresql/conf.d:ro" \
      "$image")"
    wait_for 120 "ready (archive_mode on)" sh -c \
      "docker exec '$CID' psql -U postgres -tAc 'show archive_mode' | grep -qx on"
    docker exec "$CID" pgbackrest version || fail "pgbackrest is missing from the image"
    ;;
  *)
    echo "usage: ci-boot-image.sh <web|engine|live|finops-runner|migrator|db> <image>" >&2
    exit 64
    ;;
esac
