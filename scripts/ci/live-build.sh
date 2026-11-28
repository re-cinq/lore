#!/usr/bin/env bash
# Prints the build (short commit) a Lore service reports as running. This is
# what the cluster serves, not what the values file on main asks for.
#
#   lore-api   the build of the lore-api instance that answered GET /api/versions
#              (only ready pods sit behind its Service)
#   lore-ui    GET /api/version on the public LORE_UI_URL, through the ingress
#              a browser uses; without LORE_UI_URL, lore-api's view of it
#   stations, lore-mcp
#              the build their last started instance recorded, from
#              GET /api/versions
#
# Usage: live-build.sh <service>
# Needs LORE_API_URL and a read-scoped LORE_SMOKE_TOKEN, the only credential
# read here (the shared LORE_INGEST_TOKEN is being withdrawn, as in
# smoke-test.sh). Exit 1: no build in the answer or no answer, worth retrying.
# Exit 2: the check cannot work (unset URL or token, HTTP 401/403), retrying
# will not help.
set -uo pipefail

SERVICE="${1:?service: lore-api | stations | lore-mcp | lore-ui}"
API_URL="${LORE_API_URL:-}"
TOKEN="${LORE_SMOKE_TOKEN:-}"
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT

fetch() {
  local status
  # /api/versions waits for every part it lists, the floor (30 s timeout) too.
  status=$(curl -s --max-time 45 -o "$BODY" -w '%{http_code}' "$@" || true)
  echo "${status:-000}"
}

if [ "$SERVICE" = lore-ui ] && [ -n "${LORE_UI_URL:-}" ]; then
  url="${LORE_UI_URL%/}/api/version"
  status=$(fetch "$url")
  filter='.version // empty'
else
  if [ -z "$API_URL" ] || [ -z "$TOKEN" ]; then
    echo "[lore] LORE_API_URL and LORE_SMOKE_TOKEN must be set" >&2
    exit 2
  fi
  url="${API_URL%/}/api/versions"
  status=$(fetch -H "Authorization: Bearer ${TOKEN}" "$url")
  filter='.lore[$service].build // empty'
  if [ "$SERVICE" = lore-api ]; then
    filter='.latest.build // empty'
  fi
fi

case "$status" in
  200) ;;
  401 | 403)
    echo "[lore] ${url} answered HTTP ${status}: the token may not read it (it needs the read scope)" >&2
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
