/** Canonical source of truth for the lore-ingest.yml workflow every onboarded repo installs; bump {@link LORE_INGEST_WORKFLOW_VERSION} (and the content's first-line marker) whenever it changes, or {@link ingestWorkflowStatus} reports installs `stale`. */

import { enforceTrue } from "../lib/enforce.js";

export const LORE_INGEST_WORKFLOW_PATH = ".github/workflows/lore-ingest.yml";

export const LORE_INGEST_WORKFLOW_VERSION = 13;

// v4 (#1545): fail loudly on misconfiguration/4xx, warn only on transient 5xx; v5: `--no-renames`, because rename detection lists only a moved file's destination, so its old path was never posted, never deleted, and (since #1880) never swept — as a delete + add it takes /api/ingest's existing 404→delete branch. The v5 URL binding also reads secrets.LORE_INGEST_URL ahead of the vars, so a repo can keep the endpoint hostname out of its public run logs (the runner masks secrets, not variables) without deviating from this template; the binding is additive (an unset secret falls through to the vars), so v5 installs need no re-projection and the marker stays 5. v6 (#2327): the graph job posts changed specs and ADRs as a delta through `lore-code-trace docs --post` instead of asking `ingest-graph` for a pod that clones the repo. v7: treats lore-code-trace exit 75 as a transient projection failure. v8: the graph job runs one at a time, because uploads stacked beside each other could never finish a large delta. v9: the fetch of lore-code-trace retries any error, 7 attempts 30 seconds apart, because one dropped connection from a runner skipped the projection while the run stayed green. v10: a `workflow_dispatch` trigger lets onboarding start a repo's first ingestion; a dispatch run posts every tracked file under the push paths (`git ls-files`) instead of the last commit's diff, and the graph job already sends everything when Lore has ingested no commit yet. v11 (FR-316, FR-450): the workflow grants `id-token: write`, passes `vars.LORE_CI_AUTH` to the steps that call Lore, and the ingest step trades GitHub's identity token (audience: the install address) for its bearer when that variable is `identity`, so it needs no `LORE_INGEST_TOKEN` then. v12: the push trigger names the repository's default branch instead of always `main` (`ingestWorkflowContent(defaultBranch)`; `LORE_INGEST_WORKFLOW_CONTENT` is the `main` rendering, the v11 body but for its marker and one comment), because `branches: [main]` never ingested a push on a repository whose default branch has another name. A repository whose default branch is renamed after the install keeps the old name in its workflow until Update setup writes it again. v13: the changed-files step writes its list to `$RUNNER_TEMP/lore-ingest-files.json` and outputs only its `count`, and the ingest step builds the request body from that file with `jq` and posts it with `--data-binary @file`, because the list used to travel as a step output, an env var and a `curl -d` argument, each capped at 128 KiB: a dispatch over a large docs tree then never started curl, and the empty status read as a transient failure.
const DEFAULT_BRANCH_SLOT = "<default-branch>";

const TEMPLATE = `# lore-ingest-version: 13
name: Lore Context Ingest

on:
  workflow_dispatch:
  push:
    branches: [${DEFAULT_BRANCH_SLOT}]
    paths:
      - 'CLAUDE.md'
      - 'AGENTS.md'
      - 'adrs/**'
      - 'runbooks/**'
      - 'specs/**'
      - 'teams/**'
      - '.specify/**'

permissions:
  contents: read
  id-token: write

jobs:
  ingest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2

      - name: Get changed files
        id: changes
        run: |
          # The list goes to the next step as a file: a step output reaches it
          # through an env var, and an env var or argument over 128 KiB stops
          # the step before it runs.
          FILE_LIST="\${RUNNER_TEMP}/lore-ingest-files.json"
          if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]; then
            # A dispatch run has no diff to read: it posts every tracked file
            # under the push paths above (keep the two lists identical).
            git ls-files -- 'CLAUDE.md' 'AGENTS.md' 'adrs/**' 'runbooks/**' 'specs/**' 'teams/**' '.specify/**' | jq -R -s -c 'split("\\n") | map(select(. != ""))' > "\${FILE_LIST}"
          else
            # --no-renames: a moved file must arrive as its old path (a delete)
            # plus its new path, or the old path's chunks outlive the file.
            git diff --name-only --no-renames HEAD~1 HEAD | jq -R -s -c 'split("\\n") | map(select(. != ""))' > "\${FILE_LIST}"
          fi
          echo "count=$(jq length "\${FILE_LIST}")" >> "$GITHUB_OUTPUT"

      - name: Notify Lore to ingest
        if: steps.changes.outputs.count != '0'
        env:
          LORE_CI_AUTH: \${{ vars.LORE_CI_AUTH }}
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: |
          # Misconfiguration (unset URL) is a hard error - a missing var must
          # never silently fall back and report success.
          if [ -z "\${LORE_INGEST_URL}" ]; then
            echo "::error::LORE_INGEST_URL repository variable or secret is not set - context was NOT ingested"
            exit 1
          fi
          if [ "\${LORE_CI_AUTH}" = "identity" ]; then
            # GitHub vouches for this run: trade its request token for an
            # identity token whose audience is this install's address.
            OIDC_RESPONSE=$(curl -fsS --get \\
              -H "Authorization: Bearer \${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \\
              --data-urlencode "audience=\${LORE_INGEST_URL}" \\
              "\${ACTIONS_ID_TOKEN_REQUEST_URL}") || {
              echo "::error::GitHub did not issue an identity token (is id-token: write granted?) - context was NOT ingested"
              exit 1
            }
            LORE_INGEST_TOKEN=$(printf '%s' "\${OIDC_RESPONSE}" | jq -r '.value // empty')
            if [ -z "\${LORE_INGEST_TOKEN}" ]; then
              echo "::error::GitHub's identity token response held no token - context was NOT ingested"
              exit 1
            fi
          # Same class of misconfiguration: an unset token means every POST is
          # rejected with 401, which must never pass as a green run.
          elif [ -z "\${LORE_INGEST_TOKEN}" ]; then
            echo "::error::LORE_INGEST_TOKEN repository secret is not set - context was NOT ingested"
            exit 1
          fi
          # The Authorization header rides in a file so the token never
          # appears on the curl command line (readable in the process table
          # for the request duration; the env var stays readable to same-uid
          # processes, so this narrows the exposure, not eliminates it).
          AUTH_FILE="$(mktemp)"
          BODY_FILE="$(mktemp)"
          REQUEST_FILE="$(mktemp)"
          trap 'rm -f "\${AUTH_FILE}" "\${BODY_FILE}" "\${REQUEST_FILE}"' EXIT
          printf 'Authorization: Bearer %s\\n' "\${LORE_INGEST_TOKEN}" > "\${AUTH_FILE}"
          jq -n --slurpfile files "\${RUNNER_TEMP}/lore-ingest-files.json" \\
            --arg repo "\${{ github.repository }}" --arg commit "\${{ github.sha }}" \\
            '{files: $files[0], repo: $repo, commit: $commit}' > "\${REQUEST_FILE}"
          # Capture the HTTP status instead of curl -f: a blanket warning once
          # masked a permanent 401 (unset token) as transient for a repo's
          # entire history. curl exits non-zero here only when no HTTP
          # response arrived, where -w prints 000.
          CURL_EXIT=0
          HTTP_STATUS=$(curl -s -o "\${BODY_FILE}" -w "%{http_code}" -X POST \\
            -H @"\${AUTH_FILE}" \\
            -H "Content-Type: application/json" \\
            --data-binary @"\${REQUEST_FILE}" \\
            "\${LORE_INGEST_URL}/api/ingest") || CURL_EXIT=$?
          echo "Lore ingest endpoint returned HTTP \${HTTP_STATUS:-000} (curl exit \${CURL_EXIT})"
          # Prefix each body line with '| ': the runner strips leading
          # whitespace before parsing ::workflow-commands::, so only a
          # non-whitespace prefix stops a response body from forging one. The
          # echo keeps the annotations below on a fresh line even when the
          # body has no trailing newline.
          head -c 4096 "\${BODY_FILE}" | sed 's/^/| /'
          echo
          # A URL that cannot be parsed (exit 3) or resolved (exit 6) is a
          # misconfigured LORE_INGEST_URL, not a transient blip - hard-fail
          # like the unset checks above. TLS failures (exit 35/51/60) stay in
          # the warn arm below: cert rotation windows are genuinely transient.
          if [ "\${CURL_EXIT}" = "3" ] || [ "\${CURL_EXIT}" = "6" ]; then
            echo "::error::curl could not reach \${LORE_INGEST_URL} (exit \${CURL_EXIT}) - context was NOT ingested"
            exit 1
          fi
          case "\${HTTP_STATUS}" in
            2??)
              ;;
            5??|408|429|000|"")
              # Server-side trouble, throttling, or a network blip is
              # plausibly transient - warn and rely on the next doc push to
              # retry. This workflow runs on push to the default branch and
              # never blocks a merge.
              echo "::warning::Lore ingest endpoint returned HTTP \${HTTP_STATUS:-000} (transient - next doc push retries)"
              ;;
            *)
              # Anything else (4xx auth/config, unexpected redirects) is
              # permanent - a retry will not fix it, so fail the run.
              echo "::error::Lore ingest endpoint returned HTTP \${HTTP_STATUS} - context was NOT ingested"
              exit 1
              ;;
          esac

  graph:
    runs-on: ubuntu-latest
    # One upload at a time: a delta is a diff from the last commit Lore ingested,
    # so a second one beside it repeats the work and aborts its graph writes. A
    # newer push replaces a queued run, and its diff covers the one it replaced.
    concurrency:
      group: lore-graph-projection
      cancel-in-progress: false
    steps:
      # Full history: the delta is a diff against the last commit Lore
      # ingested, which a shallow clone cannot reach.
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false

      - name: Fetch lore-code-trace
        env:
          LORE_CI_AUTH: \${{ vars.LORE_CI_AUTH }}
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: |
          # Misconfiguration (unset URL) is a hard error - a missing var must
          # never silently fall back and report success.
          if [ -z "\${LORE_INGEST_URL}" ]; then
            echo "::error::LORE_INGEST_URL repository variable or secret is not set - specs and ADRs were NOT projected"
            exit 1
          fi
          # Same class of misconfiguration: an unset token means every POST is
          # rejected with 401, which must never pass as a green run. A
          # repository on identity tokens holds no such secret.
          if [ "\${LORE_CI_AUTH}" != "identity" ] && [ -z "\${LORE_INGEST_TOKEN}" ]; then
            echo "::error::LORE_INGEST_TOKEN repository secret is not set - specs and ADRs were NOT projected"
            exit 1
          fi
          # The binary that posts the delta is served by Lore itself, so it
          # always matches the server's ingest contract. A fetch gets 7
          # attempts 30 seconds apart, retrying any error, so one dropped
          # connection or a lore-api rollout does not skip the projection. One
          # that still fails is plausibly transient - warn and rely on the next
          # doc push, which diffs from the last commit Lore ingested and so
          # catches up.
          for artifact in linux-amd64 checksums.txt; do
            if ! curl -fsSL --connect-timeout 20 --retry 6 --retry-delay 30 --retry-all-errors "\${LORE_INGEST_URL}/dist/lore-code-trace/\${artifact}" -o "\${artifact}"; then
              echo "::warning::lore-code-trace (\${artifact}) could not be fetched from Lore - specs and ADRs were NOT projected (transient - next doc push retries)"
              rm -f linux-amd64 checksums.txt
              exit 0
            fi
          done
          # A binary that does not match its checksum is never run, and that
          # is a failure, not a skip.
          echo "$(awk '/ linux-amd64$/{print $1}' checksums.txt)  linux-amd64" | sha256sum -c -
          mv linux-amd64 lore-code-trace
          chmod +x lore-code-trace

      # lore-code-trace posts the changed specs and ADRs, content inline, to
      # Lore, which projects them in-process: no pod clones this repository.
      - name: Project specs and ADRs into the graph
        if: hashFiles('lore-code-trace') != ''
        env:
          LORE_CI_AUTH: \${{ vars.LORE_CI_AUTH }}
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_API_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: |
          # A binary older than the docs subcommand ignores the argument and
          # runs the repository's tests instead. Printing the selection proves
          # the subcommand exists before anything is posted.
          if ! ./lore-code-trace docs | grep '"specs"' > /dev/null; then
            echo "::error::the lore-code-trace Lore serves has no docs subcommand - specs and ADRs were NOT projected"
            exit 1
          fi
          if ./lore-code-trace docs --post; then
            exit 0
          else
            TRACE_EXIT=$?
          fi
          if [ "\${TRACE_EXIT}" = "75" ]; then
            echo "::warning::lore-code-trace graph projection will retry on next doc push"
            exit 0
          fi
          exit "\${TRACE_EXIT}"
`;

const PLAIN_BRANCH = /^[A-Za-z][A-Za-z0-9_-]*$/;
const YAML_WORDS = /^(true|false|yes|no|on|off|null|y|n|~)$/i;

/** The lore-ingest.yml a repository installs: the template with its push trigger naming the repository's default branch. */
export function ingestWorkflowContent(defaultBranch: string): string {
  return TEMPLATE.replace(DEFAULT_BRANCH_SLOT, () =>
    branchEntry(defaultBranch),
  );
}

/** The branch as one entry of the push trigger's `branches` list. `main` and other plain words stay bare, as every install has them; any other name is a single-quoted YAML scalar with `'` doubled, and the characters GitHub reads as a pattern (`+`, `?`, `*`, `[`, `]`, `!`, `\`) are escaped so the entry matches that one branch. */
function branchEntry(defaultBranch: string): string {
  enforceTrue(
    defaultBranch !== "" && !/[\r\n]/.test(defaultBranch),
    Error,
    `not a branch name the ingest workflow can name: ${JSON.stringify(defaultBranch)}`,
  );

  if (PLAIN_BRANCH.test(defaultBranch) && !YAML_WORDS.test(defaultBranch)) {
    return defaultBranch;
  }
  const literal = defaultBranch.replace(/[\\+?*[\]!]/g, "\\$&");

  return `'${literal.replace(/'/g, "''")}'`;
}

/** The workflow of a repository whose default branch is `main`. */
export const LORE_INGEST_WORKFLOW_CONTENT = ingestWorkflowContent("main");

export type IngestWorkflowStatus = "missing" | "stale" | "aligned";

/** Read the `# lore-ingest-version: N` marker, or null when absent. */
export function parseIngestWorkflowVersion(content: string): number | null {
  const match = content.match(/^#\s*lore-ingest-version:\s*(\d+)/m);

  return match ? parseInt(match[1], 10) : null;
}

/** Classifies a repo's installed workflow against the canonical version; null content means absent, and a missing/older marker is `stale` (legacy installs predate the marker and carry the broken body). */
export function ingestWorkflowStatus(
  content: string | null,
): IngestWorkflowStatus {
  if (content === null) {
    return "missing";
  }
  const version = parseIngestWorkflowVersion(content);

  return version !== null && version >= LORE_INGEST_WORKFLOW_VERSION
    ? "aligned"
    : "stale";
}
