#!/usr/bin/env bash
# Writes the export of Lore's lines, agents and skills into the shared pack
# repository (re-cinq/lore-assembly-lines), which Lore alone edits: Lore wins,
# so a file Lore no longer ships is deleted there.
#
#   publish-pack.sh <export-dir> <lore-sha>              commit to the target's main
#   publish-pack.sh <export-dir> <lore-sha> --tag vX.Y.Z  tag a commit holding the export, main stays
#
# PACK_REPO_URL     target repository (default https://github.com/re-cinq/lore-assembly-lines.git)
# GH_TOKEN          write token for github.com; sent as a header, never printed
# LORE_COMMIT_SUBJECT  first line of the Lore commit, for the message (default "sync")
set -euo pipefail

PACK_REPO_URL="${PACK_REPO_URL:-https://github.com/re-cinq/lore-assembly-lines.git}"
KEPT=(.git .github .gitignore LICENSE)

fail() {
  echo "[lore] $*" >&2
  exit 1
}

[ "$#" -ge 2 ] || fail "usage: publish-pack.sh <export-dir> <lore-sha> [--tag vX.Y.Z]"
EXPORT_DIR="$(cd "$1" && pwd)"
LORE_SHA="$2"
TAG=""
if [ "${3:-}" = "--tag" ]; then
  TAG="${4:-}"
  [ -n "${TAG}" ] || fail "--tag needs a version"
fi

export GIT_AUTHOR_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="${GIT_AUTHOR_NAME}"
export GIT_COMMITTER_EMAIL="${GIT_AUTHOR_EMAIL}"

if [ -n "${GH_TOKEN:-}" ]; then
  AUTH="$(printf 'x-access-token:%s' "${GH_TOKEN}" | base64 -w0)"
  export GIT_CONFIG_COUNT=1
  export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
  export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${AUTH}"
fi

SUBJECT="$(printf '%s' "${LORE_COMMIT_SUBJECT:-sync}" | head -n 1)"
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT

# Clones main and leaves exactly the export plus the kept files, staged.
stage_export() {
  rm -rf "${WORK}/repo"
  git clone --quiet --branch main "${PACK_REPO_URL}" "${WORK}/repo"
  cd "${WORK}/repo"
  local entry keep
  for entry in $(ls -A); do
    for keep in "${KEPT[@]}"; do
      [ "${entry}" = "${keep}" ] && continue 2
    done
    rm -rf -- "${entry}"
  done
  cp -R "${EXPORT_DIR}/." .
  git add -A
}

publish_main() {
  local attempt
  for attempt in 1 2; do
    stage_export
    if git diff --cached --quiet; then
      echo "[lore] pack unchanged"
      return 0
    fi
    git commit --quiet -m "Lore ${LORE_SHA:0:9}: ${SUBJECT}" -m "Lore-Commit: ${LORE_SHA}"
    if git push --quiet origin HEAD:main; then
      echo "[lore] pushed ${LORE_SHA:0:9} to main"
      return 0
    fi
    echo "[lore] push refused, starting again from the new main"
  done
  fail "main moved twice while publishing"
}

publish_tag() {
  stage_export
  local tree
  tree="$(git write-tree)"
  if git ls-remote --exit-code --tags origin "refs/tags/${TAG}" >/dev/null 2>&1; then
    git fetch --quiet origin "refs/tags/${TAG}:refs/tags/${TAG}"
    if [ "$(git rev-parse "${TAG}^{tree}")" = "${tree}" ]; then
      echo "[lore] tag ${TAG} already holds this tree"
      return 0
    fi
    fail "tag ${TAG} already holds another tree"
  fi
  git tag "${TAG}" "$(git commit-tree "${tree}" -p HEAD -m "Lore ${TAG}" -m "Lore-Commit: ${LORE_SHA}")"
  git push --quiet origin "refs/tags/${TAG}"
  echo "[lore] pushed tag ${TAG}"
}

if [ -n "${TAG}" ]; then
  publish_tag
else
  publish_main
fi
