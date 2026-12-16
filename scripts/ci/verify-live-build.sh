#!/usr/bin/env bash
# Waits until a service runs the build this workflow deployed, or a newer build
# of main that contains it, and fails loudly when it never does.
#
# The deploy job only records the new tag on main; Argo CD rolls it out later,
# or not at all. A green deploy job therefore proves nothing about the cluster:
# a merged fix has stayed unshipped behind green checks more than once (#1133).
# What the service itself reports (live-build.sh) is the proof.
#
# Usage: verify-live-build.sh <service> <expected_tag>
#   service: lore-api | stations | lore-mcp | lore-ui
# VERIFY_ATTEMPTS (default 40) times VERIFY_INTERVAL seconds (default 30) bound
# the wait. Run it in a checkout with the history of main: a newer live build
# counts only when git shows it is on VERIFY_MAIN_REF (default origin/main) and
# contains the expected one. When the check cannot work at all (exit 2 of
# live-build.sh: no URL or token, HTTP 401/403) it exits 2, or with
# VERIFY_UNREADABLE=warn it warns and exits 0, so the deploy is not reported
# as failed for a check that could not run. An identity token refused three times
# in a row (exit 3 of live-build.sh) counts as such a check too.
set -uo pipefail

SERVICE="${1:?service: lore-api | stations | lore-mcp | lore-ui}"
EXPECTED="${2:?image tag that was deployed}"
ATTEMPTS="${VERIFY_ATTEMPTS:-40}"
INTERVAL="${VERIFY_INTERVAL:-30}"
MAIN_REF="${VERIFY_MAIN_REF:-origin/main}"
UNREADABLE="${VERIFY_UNREADABLE:-fail}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ERR="$(mktemp)"
trap 'rm -f "$ERR"' EXIT

contains_expected() {
  local live="$1"

  if [ "$live" = "$EXPECTED" ]; then
    return 0
  fi
  # A build merged after this run's checkout is not in the local history yet.
  if ! git cat-file -e "${live}^{commit}" 2>/dev/null; then
    git fetch --quiet origin main 2>/dev/null || true
  fi
  git merge-base --is-ancestor "$EXPECTED" "$live" 2>/dev/null || return 1
  if git merge-base --is-ancestor "$live" "$MAIN_REF" 2>/dev/null; then
    return 0
  fi
  # A re-run of an older run starts with main as it was then.
  git fetch --quiet origin main 2>/dev/null || true
  git merge-base --is-ancestor "$live" "$MAIN_REF" 2>/dev/null
}

live=""
seen=""
refusals=0
for attempt in $(seq 1 "$ATTEMPTS"); do
  live=$(bash "$HERE/live-build.sh" "$SERVICE" 2>"$ERR")
  code=$?
  if [ "$code" -eq 3 ]; then refusals=$((refusals + 1)); else refusals=0; fi
  if [ "$code" -eq 2 ] || [ "$refusals" -ge 3 ]; then
    cat "$ERR" >&2
    if [ "$UNREADABLE" = warn ]; then
      # A deploy workflow on main: the smoke test after this job still judges the
      # deploy by its health check, as it does without LORE_SMOKE_TOKEN (FR-522).
      echo "::warning::The rollout of ${EXPECTED} to ${SERVICE} is not confirmed: this check cannot read which build runs ($(tr '\n' ' ' <"$ERR"))."
      exit 0
    fi
    echo "[lore] cannot read which build ${SERVICE} runs; fix this check's URL or token. This says nothing about the deploy itself." >&2
    exit 2
  fi
  [ -n "$live" ] && seen="$live"
  echo "[lore] attempt ${attempt}/${ATTEMPTS}: ${SERVICE} runs ${live:-<no answer: $(tr '\n' ' ' <"$ERR")>}, expected ${EXPECTED} or newer"
  if [ -n "$live" ] && contains_expected "$live"; then
    echo "[lore] ${SERVICE} runs ${live}, which contains ${EXPECTED}"
    exit 0
  fi
  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    sleep "$INTERVAL"
  fi
done

if [ -z "$seen" ]; then
  echo "[lore] ${SERVICE} never answered which build it runs ($(tr '\n' ' ' <"$ERR")); cannot tell whether ${EXPECTED} reached the cluster." >&2
  exit 1
fi
echo "[lore] ${SERVICE} never reported ${EXPECTED} or a newer build of main (last seen: ${seen}). The deploy did not reach the cluster." >&2
exit 1
