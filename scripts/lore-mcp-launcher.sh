#!/bin/bash
# Installed as ~/.lore/bin/lore-mcp, the command Claude Code starts for the
# lore-context MCP server (specs/npx-install FR-016 to FR-018).
#
# It starts the newest release of the adapter with npx. When npm's registry
# does not answer it starts the release npm has cached, and when another
# session is installing the same release at that moment it tries once more.
# stdin and stdout are the MCP channel and are never touched; the adapter's
# stderr is passed on as it is written.
#
# LORE_NPX and LORE_NODE are the absolute paths setup ran under: Claude Code
# starts this with a PATH that may hold no Node at all.

PACKAGE="@re-cinq/lore-mcp@latest"
NPX="${LORE_NPX:-npx}"

if [ -n "${LORE_NODE:-}" ]; then PATH="$(dirname "$LORE_NODE"):$PATH"; fi

# A registry that says nothing fails after 5 seconds, not after npm's 5 minutes.
export npm_config_fetch_timeout=5000
export npm_config_fetch_retries=0

refuse() {
  echo "[lore] Lore did not start: $1" >&2
  exit 1
}

command -v "$NPX" >/dev/null || refuse "there is no npx at $NPX. Run 'npx -y @re-cinq/lore-mcp@latest setup' again."
WORK="$(mktemp -d)" || refuse "no temporary folder could be made."
ERRORS="$WORK/stderr"
CHILD=""
trap 'rm -rf "$WORK"' EXIT
trap 'kill "$CHILD" 2>/dev/null' TERM INT HUP

# Runs npx with the caller's stdin and stdout. Its stderr is passed on line by
# line and its first 100 lines are kept in $ERRORS, which is where npm writes
# its own failure; a session's worth of adapter log is not kept. Sets STATUS,
# and FAILURE to npm's error code (E...) when npx failed before the adapter
# started, empty once the adapter ran.
attempt() {
  local pipe="$WORK/pipe" copier

  rm -f "$pipe"
  mkfifo "$pipe"
  : >"$ERRORS"
  awk -v kept="$ERRORS" 'NR <= 100 { print > kept; fflush(kept) } { print; fflush() }' <"$pipe" >&2 &
  copier=$!
  "$NPX" "$@" <&0 2>"$pipe" &
  CHILD=$!
  wait "$CHILD"
  STATUS=$?
  wait "$CHILD" 2>/dev/null
  wait "$copier"
  FAILURE="$(sed -n 's/^npm error code \(E[A-Z0-9_]*\)$/\1/p' "$ERRORS" | head -1)"
}

attempt -y --loglevel=error "$PACKAGE"

if [ "$FAILURE" = "ENOTEMPTY" ]; then attempt -y --loglevel=error "$PACKAGE"; fi

if [ -z "$FAILURE" ]; then exit "$STATUS"; fi

REGISTRY_FAILURE="$FAILURE"
attempt --offline -y --loglevel=error "$PACKAGE"

if [ -z "$FAILURE" ]; then exit "$STATUS"; fi

refuse "npm could not fetch $PACKAGE ($REGISTRY_FAILURE) and holds no cached release of it ($FAILURE). Start a new session once npm can fetch it."
