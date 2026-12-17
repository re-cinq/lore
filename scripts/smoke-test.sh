#!/bin/bash
set -euo pipefail
TMP_BODY="$(mktemp)"
trap 'rm -f "$TMP_BODY"' EXIT

API_URL="${LORE_API_URL:?LORE_API_URL must be set}"
# A read-scoped token of the smoke test's own, and the only stored credential
# read here: the shared LORE_INGEST_TOKEN is being withdrawn. Without it the
# database check runs with the run's GitHub identity token where the job may
# ask for one, and is skipped, loudly, where it may not.
TOKEN="${LORE_SMOKE_TOKEN:-}"
FAILURES=0

pass() { echo "  ✓ $1"; }
fail() { echo "  ✗ $1"; FAILURES=$((FAILURES + 1)); }

echo "[smoke] Running post-deploy smoke tests against $API_URL"

# 1. Health — retried: smoke runs right after a rolling deploy, so the LB can
# briefly route to a pod that hasn't passed its readiness probe yet. A single
# shot here false-failed otherwise-healthy deploys (the checks below pass a
# moment later). Poll up to 5×/3s before declaring it down.
#
# Every try says what came back: the HTTP status, how long the answer took, and
# the body. A health check that failed used to print nothing at all for a
# refused connection, a 5xx or a timeout alike, so a red run could not say
# which of them it was. Status 000 is curl's own: a refused connection, or no
# HTTP answer within the wait.
HEALTH_WAIT="${SMOKE_HEALTH_WAIT:-5}"
HEALTH_TRIES="${SMOKE_HEALTH_TRIES:-5}"
HEALTH_PAUSE="${SMOKE_HEALTH_PAUSE:-3}"
echo "[smoke] Health..."
# A try passes only on a transfer curl finished (exit 0), status 200 and a
# body that says ok. curl's exit code is named when it is not 0: 28 is its
# timeout, also one that hits after the headers came. The try lines show the
# first 300 bytes of the body; the check and the failure line use all of it.
HEALTH=""
HEALTH_SEEN="no answer"
HEALTH_EXIT=0
health_ok() {
  [ "$HEALTH_EXIT" -eq 0 ] && [ "${HEALTH_SEEN%% *}" = "200" ] &&
    echo "$HEALTH" | jq -e '.status == "ok"' >/dev/null 2>&1
}
health_line() {
  local exit_note=""

  [ "$HEALTH_EXIT" -eq 0 ] || exit_note=" (curl exit $HEALTH_EXIT)"
  echo "HTTP $HEALTH_SEEN$exit_note ${1:-<no body>}"
}
for try in $(seq 1 "$HEALTH_TRIES"); do
  : >"$TMP_BODY"
  if HEALTH_SEEN=$(curl -s --max-time "$HEALTH_WAIT" -o "$TMP_BODY" -w "%{http_code} after %{time_total}s" "$API_URL/healthz" 2>/dev/null); then
    HEALTH_EXIT=0
  else
    HEALTH_EXIT=$?
  fi
  HEALTH=$(cat "$TMP_BODY")
  echo "  try $try/$HEALTH_TRIES: $(health_line "$(head -c 300 "$TMP_BODY")")"
  health_ok && break
  [ "$try" -lt "$HEALTH_TRIES" ] && sleep "$HEALTH_PAUSE"
done
if health_ok; then
  pass "healthz"
else
  fail "healthz: $(health_line "$HEALTH")"
fi

# 2. The database behind lore-api. Retried for the same reason as healthz: right
# after a rolling deploy the DB can stall briefly (migration hook + startup
# reconcile), and a single shot false-failed an otherwise-healthy deploy.
#
# With LORE_SMOKE_TOKEN: the repo-status read. Without it, in a job that may ask
# GitHub for the run's identity token (`id-token: write`): the build lore-api
# names on GET /api/version. lore-api accepts that token only after it found the
# run's repository in its database, on every call, so an answer proves a read.
# With neither, the check is skipped, loudly.
DB_TRIES="${SMOKE_DB_TRIES:-5}"
DB_PAUSE="${SMOKE_DB_PAUSE:-3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ -n "$TOKEN" ]; then
  echo "[smoke] Repo status..."
  REPO_STATUS=""
  REPO_STATUS_CODE=""
  for _ in $(seq 1 5); do
    # -w keeps the status on failure; -sf would swallow it and a 401/403 (a token
    # that no longer matches the cluster's) then reads as an empty response.
    REPO_STATUS=$(curl -s --max-time 5 -o /dev/stderr -w "%{http_code}" -H "Authorization: Bearer $TOKEN" "$API_URL/api/repo-status?repo=re-cinq/lore" 2>"$TMP_BODY" || echo "000")
    REPO_STATUS_CODE="$REPO_STATUS"
    REPO_STATUS=$(cat "$TMP_BODY")
    echo "$REPO_STATUS" | jq -e '.onboarded == true' >/dev/null 2>&1 && break
    sleep 3
  done
  if echo "$REPO_STATUS" | jq -e '.onboarded == true' >/dev/null 2>&1; then
    pass "repo-status"
  else
    fail "repo-status: HTTP ${REPO_STATUS_CODE} ${REPO_STATUS:0:200}"
  fi
elif [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ]; then
  echo "[smoke] Database (read with the run's identity token)..."
  # live-build.sh: 0 a build was named; 1 lore-api did not answer or answered an
  # error; 2 and 3 it refused the token; 4 GitHub issued none. Only 1 says
  # something about lore-api, so only 1 fails the deploy: on any try, whatever
  # the other tries met, unless a try named a build.
  DB_CODE=1
  DB_BUILD=""
  DB_ERROR=""
  for try in $(seq 1 "$DB_TRIES"); do
    if DB_BUILD=$(bash "$HERE/ci/live-build.sh" lore-api 2>"$TMP_BODY"); then
      DB_CODE=0
    else
      DB_CODE=$?
    fi
    DB_SAID=$(tr '\n' ' ' <"$TMP_BODY")
    echo "  try $try/$DB_TRIES: ${DB_BUILD:+build $DB_BUILD}${DB_SAID}"
    [ "$DB_CODE" -eq 1 ] && DB_ERROR="$DB_SAID"
    if [ "$DB_CODE" -eq 0 ] || [ "$DB_CODE" -eq 2 ]; then
      break
    fi
    [ "$try" -lt "$DB_TRIES" ] && sleep "$DB_PAUSE"
  done
  if [ "$DB_CODE" -eq 0 ]; then
    pass "database (lore-api looked this run's repository up in it)"
  elif [ -n "$DB_ERROR" ]; then
    fail "database: ${DB_ERROR}"
  else
    echo "::warning::The database behind lore-api was NOT checked: the read with the run's identity token could not be made (${DB_SAID})"
  fi
else
  echo "[smoke] Repo status..."
  echo "::warning::LORE_SMOKE_TOKEN is not set - the repo-status check (the database behind lore-api) was NOT run"
  echo "  - repo-status skipped"
fi

# NOTE: no task create/cancel check here on purpose. A post-deploy smoke test is
# a GitHub Actions concern — its verdict belongs on the CI check, not in Lore's
# task table. POSTing to /api/task left a permanent cancelled row per deploy
# (cancel is a soft status change, not a delete) that surfaced as a phantom
# "Failed" assembly-line run and briefly enqueued a real, dispatchable task on
# prod. healthz + the database check already prove the service + DB are live. If write-
# path coverage is ever wanted, use a non-persisting probe (invalid body → 400).

# Summary
echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "[smoke] All tests passed ✓"
  exit 0
else
  echo "[smoke] $FAILURES test(s) failed ✗"
  exit 1
fi
