#!/usr/bin/env bash
# Prints the build (short commit) a Lore service reports as running. This is
# what the cluster serves, not what the values file on main asks for.
#
#   lore-api   GET /api/version: the build of the lore-api instance that
#              answered (only ready pods sit behind its Service). The route
#              answers a run GitHub vouches for, so this asks GitHub for the
#              run's identity token, addressed to LORE_API_URL, and shows it.
#              A lore-api older than the route answers 404, worth retrying:
#              the rollout that brings the route is still on its way
#   lore-ui    GET /api/version on the public LORE_UI_URL, through the ingress
#              a browser uses; without LORE_UI_URL, lore-api's view of it
#   stations, lore-mcp
#              the build their last started instance recorded, from
#              GET /api/versions
#
# Usage: live-build.sh <service>
# Needs LORE_API_URL. lore-api needs a job with `id-token: write` and no stored
# credential; GET /api/versions needs a read-scoped LORE_SMOKE_TOKEN (the
# shared LORE_INGEST_TOKEN is being withdrawn, as in smoke-test.sh); lore-ui's
# public route is sent no credential.
# Exit 1: no build in the answer or no answer, worth retrying. Exit 2: the check
# cannot work (unset URL or token, no identity token to ask for, HTTP 401/403),
# retrying will not help. Exit 3: lore-api answered the run's identity token with
# 401, which it also does while it cannot fetch GitHub's signing keys: worth a
# few more tries, not the whole wait. Exit 4: GitHub issued no identity token,
# so lore-api was not asked: worth retrying, and it says nothing about lore-api.
set -uo pipefail

SERVICE="${1:?service: lore-api | stations | lore-mcp | lore-ui}"
API_URL="${LORE_API_URL:-}"
TOKEN="${LORE_SMOKE_TOKEN:-}"
BODY="$(mktemp)"
AUTH="$(mktemp)"
trap 'rm -f "$BODY" "$AUTH"' EXIT

fetch() {
  local status
  # /api/versions waits for every part it lists, the floor (30 s timeout) too.
  status=$(curl -s --max-time 45 -o "$BODY" -w '%{http_code}' "$@" || true)
  echo "${status:-000}"
}

# Writes this run's GitHub identity token, addressed to lore-api, as a header
# into $AUTH. Tokens ride in that file, never on a command line.
identity_header() {
  local status token

  if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
    echo "[lore] this job has no GitHub identity token to show lore-api (it needs the permission id-token: write)" >&2
    return 2
  fi
  printf 'Authorization: Bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" >"$AUTH"
  # The audience is the address lore-api itself is configured with, unchanged.
  status=$(fetch --get -H @"$AUTH" --data-urlencode "audience=${API_URL}" "$ACTIONS_ID_TOKEN_REQUEST_URL")
  token=$(jq -r '.value // empty' "$BODY" 2>/dev/null)
  if [ "$status" != 200 ] || [ -z "$token" ]; then
    echo "[lore] GitHub issued no identity token for this run (HTTP ${status})" >&2
    return 4
  fi
  printf 'Authorization: Bearer %s\n' "$token" >"$AUTH"
}

if [ "$SERVICE" = lore-ui ] && [ -n "${LORE_UI_URL:-}" ]; then
  url="${LORE_UI_URL%/}/api/version"
  status=$(fetch "$url")
  filter='.version // empty'
  refused="this route is public, so something in front of it refuses the call"
elif [ "$SERVICE" = lore-api ]; then
  if [ -z "$API_URL" ]; then
    echo "[lore] LORE_API_URL must be set" >&2
    exit 2
  fi
  identity_header || exit $?
  url="${API_URL%/}/api/version"
  status=$(fetch -H @"$AUTH" "$url")
  filter='.build // empty'
  refused="lore-api did not accept this run's GitHub identity token (it takes one from the default branch of a repository onboarded there, addressed to its own LORE_API_URL)"
else
  if [ -z "$API_URL" ] || [ -z "$TOKEN" ]; then
    echo "[lore] LORE_API_URL and LORE_SMOKE_TOKEN must be set" >&2
    exit 2
  fi
  url="${API_URL%/}/api/versions"
  status=$(fetch -H "Authorization: Bearer ${TOKEN}" "$url")
  filter='.lore[$service].build // empty'
  refused="the token may not read it (it needs the read scope)"
fi

case "$status" in
  200) ;;
  401 | 403)
    echo "[lore] ${url} answered HTTP ${status}: ${refused}" >&2
    [ "$SERVICE" = lore-api ] && [ "$status" = 401 ] && exit 3
    exit 2
    ;;
  *)
    echo "[lore] no answer from ${url} (HTTP ${status})" >&2
    exit 1
    ;;
esac

if ! jq -er --arg service "$SERVICE" "$filter" "$BODY"; then
  echo "[lore] ${url} names no build for ${SERVICE}" >&2
  exit 1
fi
