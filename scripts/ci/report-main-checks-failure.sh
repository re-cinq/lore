#!/usr/bin/env bash
# Leave a trace OUTSIDE the Actions tab when the checks fail on main.
#
# A pull request's checks run on its own branch, so main can turn red from two
# merges that were each green. This upserts ONE open issue, as
# report-deploy-failure.sh does for a deploy: a comment when the issue is
# already open, a new issue otherwise, naming the commit, the checks that
# failed and the run. So main staying red over several pushes makes one issue
# with a comment for each, never a second issue.
#
# Usage: report-main-checks-failure.sh <commit sha> <failed checks>
#   failed checks: the names run-quick-checks.sh printed, or "unknown".
# No-op (exit 0) without GH_TOKEN + GITHUB_REPOSITORY, so a local run never
# files anything. Never fails the caller: reporting a failure must not mask it.
set -uo pipefail

SHA="${1:?commit on main the checks ran on}"
FAILED="${2:?names of the failed checks, or unknown}"

LABEL="main-checks-failed"

if [ -z "${GH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
  echo "[lore] GH_TOKEN/GITHUB_REPOSITORY unset — main checks failure not reported as an issue"
  exit 0
fi

server="${GITHUB_SERVER_URL:-https://github.com}"
run_url="${server}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID:-unknown}"
commit_url="${server}/${GITHUB_REPOSITORY}/commit/${SHA}"
# Commit-free on purpose: the title is the dedupe key across later failures,
# each of which is on a new commit (the body names it).
title="Checks failed on main"
body=$(
  cat <<EOF
The quick checks failed on \`main\`. Each pull request was checked on its own branch, so this is most likely two merges that were each green and do not fit together.

| | |
| --- | --- |
| commit | [\`${SHA:0:7}\`](${commit_url}) |
| failed checks | ${FAILED} |
| run | ${run_url} |

The log of the run names the failing test under each check. This issue is updated on every further failure while main stays red, and can be closed once a run of Main Checks passes.
EOF
)

# The label has to exist before an issue can carry it; --force only updates it.
gh label create "$LABEL" --repo "$GITHUB_REPOSITORY" --color B60205 \
  --description "The quick checks failed on main after a merge" \
  --force >/dev/null 2>&1 || true

# A lookup that fails is not "no open issue": filing then could make a second one.
if ! existing=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --label "$LABEL" \
  --search "\"${title}\" in:title" --json number --jq '.[0].number // empty' 2>/dev/null); then
  echo "[lore] could not look up the open main-checks-failed issue; not filing a possible duplicate"
  exit 0
fi

if [ -n "$existing" ]; then
  gh issue comment "$existing" --repo "$GITHUB_REPOSITORY" --body "$body" \
    && echo "[lore] main checks failure recorded on issue #${existing}" \
    || echo "[lore] could not comment on issue #${existing}"
  exit 0
fi

gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --label "$LABEL" --body "$body" \
  && echo "[lore] main checks failure filed as a new issue" \
  || echo "[lore] could not file the main-checks-failed issue"
exit 0
