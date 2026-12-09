#!/usr/bin/env bash
# The whole-repo eslint run of the PR checks' lint row, in two processes: the
# apps, then everything else. In one process the type-aware lint grew past the
# 7 GB heap the 7.9 GB runner can give it (#4432); apart, the apps peak at about
# 4.5 GB and the rest at about 2.5 GB. Both always run, so every finding is
# reported, and the row fails when either does.
set -uo pipefail

eslint="${LORE_ESLINT:-npx eslint}"
export NODE_OPTIONS="--max-old-space-size=7168"

status=0
echo "[lint] apps/ (web-ui is linted on its own row)"
$eslint apps --ignore-pattern "apps/web-ui/**" "$@" || status=1
echo "[lint] everything outside apps/"
$eslint . --ignore-pattern "apps/**" "$@" || status=1

exit "$status"
