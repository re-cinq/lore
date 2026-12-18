# lore-code-trace

The portable **CI test-ingestion orchestrator** — the repo's first (and only) Go
module. It reads a repo's `.lore/test-commands.yml` manifest, runs the full test
suite through the manifest's `list`/`run` commands, normalizes coverage into
canonical line ranges, and prints the report — or, with `--post`, sends it to
lore-api's delta route, `POST /api/repos/{owner}/{repo}/ingest`, which feeds the
spec-traceability graph. It runs in each onboarded repo's `lore-tests.yml`
workflow on push to `main` (and in local dev sandboxes); it replaced the old
`npm run trace:run-tests` TypeScript CLI. See
[`specs/project-test-interface/`](../../specs/project-test-interface/spec.md)
(+ [`contracts/test-commands.md`](../../specs/project-test-interface/contracts/test-commands.md))
and [ADR-023](../../adrs/ADR-023-ci-driven-doc-and-test-projection.md).

## What it does

1. Resolves the git root, commit, branch, and `owner/repo` (from
   `remote.origin.url`).
2. Loads `.lore/test-commands.yml` and validates it: `run` is the only
   required field, and an unknown `coverage_format` is cleared rather than
   rejected. Optional: `list`, `coverage_format` (`lcov|cobertura|json`), `cwd`
   (monorepo subdir, default `.`) and `path_prefix_strip`. A polyglot repo may
   declare a YAML array; every entry's tests go into one report. An entry with
   no `list` runs whole and has no tests to enumerate, so it is skipped with a
   log line rather than failing the report.
3. Runs `list` (a JSON array of `{id, name, file, startLine, endLine, suite?,
   spec?}` descriptors), then runs the `run` command **once per file** (4-way
   concurrent), substituting the file path for `{selector}`.
4. Parses each run's output by `coverage_format` — `json` expects
   `{passed, covered}` on stdout; `lcov` / `cobertura` are parsed **in the
   binary** into `{file, startLine, endLine}` ranges (the server never parses
   coverage formats). For lcov/cobertura the exit code is pass/fail and per-test
   `TN:` grouping is dropped — the file is the coverage granularity. A failed or
   unparseable per-file run is logged and skipped, never fatal.
5. Prints the `{commit, branch, tests, results}` report as JSON to stdout, or
   with `--post` reads `$LORE_API_URL/api/repos/<o>/<r>/ingest-state` and
   POSTs only what changed since the last ingested commit to
   `$LORE_API_URL/api/repos/<o>/<r>/ingest` with a bearer token. A file in the
   report loses any test it no longer lists. A full post (no reachable commit,
   or `--full`) also lists every path git tracks, so the server drops the rows
   of test files the repo no longer has. A run whose commit is older than the
   recorded one posts nothing and succeeds: it fetches its branch from `origin`
   to tell, so a checkout that cannot (`persist-credentials: false` on a private
   repo) posts its full report as before, and so does a `--full` run. Ingest is
   idempotent (xid upserts), so re-sending is safe. The chunked
   `$LORE_WEBHOOK_URL/api/webhook/ci-tests` fallback is still in the binary,
   but the Floor that served that route was deleted on 2026-10-02.

## Specs and ADRs: `docs`

`lore-code-trace docs --post` sends the repo's specs and ADRs to lore-api
(`POST /api/repos/{owner}/{repo}/ingest`), one delta per kind, with the files'
content inline. lore-api projects them in-process: no event, no assembly run,
no pod, no clone.

1. Fetches the last commit Lore ingested for the kind (`GET …/ingest-state`).
2. With a reachable commit, posts only the kind's files `git diff` names as
   changed, plus its deleted paths. The checkout needs full history
   (`fetch-depth: 0`).
3. With no recorded commit, an unreachable one, a changed `.lore/ingest.yml`,
   or `--force`, posts every file of the kind and the list of paths the tree
   holds, so the server prunes docs that are gone.
4. A push that changed no file of the kind still posts an empty delta, so the
   stored commit advances.

Which files belong to a kind: markdown under `specs/` and `.specify/` (specs)
or `adrs/` (ADRs), unless `.lore/ingest.yml` declares glob patterns for the
kind (`**`, `*`, `?`). A manifest that does not parse fails the run. Without `--post`, `docs` prints the selection as JSON,
which is how to check a manifest's patterns locally.

## Spec links: `links`

`lore-code-trace links` checks every test link the repo's specs and ADRs carry
(`([validated by …](path/to/test.ts#L42))`) against the checkout, and fails
with one GitHub annotation per broken link: the file is gone, the line is past
the end of the file, or the link is not at the end of its statement.

lore-api parses the links (`POST /api/spec-links/parse`), so this check and the
graph agree on what a link is. The binary judges them against the tree.

- On a pull request it judges only what the change could have broken: the docs
  it touched, and links pointing at files it touched. The base comes from
  `--base <branch>` or `GITHUB_BASE_REF`, and the checkout needs full history.
- `--all`, or no known base, checks everything.
- When lore-api does not answer, or the URL or token is unset, the check is
  skipped with a warning and passes. A refused token fails it.

## Flags

| Flag      | Effect                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------- |
| `--post`  | POST to Lore instead of printing. Requires the env vars.                                           |
| `--force` | `docs` only: post every file and have Lore re-project it even when its content hash is unchanged.  |
| `--all`   | `links` only: check every link instead of only what the change could have broken.                  |
| `--base`  | `links` only: the branch the change targets. Defaults to `GITHUB_BASE_REF`.                        |

Exit code: `0` on success, `1` on any fatal error
(errors go to stderr, prefixed `lore-code-trace:`).

## Environment variables

| Variable               | Purpose                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `LORE_API_URL`         | Base URL of lore-api (`--post`): the incremental ingest for the test report, and the only path for `docs`. |
| `LORE_WEBHOOK_URL`     | Legacy: the chunked fallback's base URL. Its server (Lore's own Floor) was deleted on 2026-10-02.       |
| `LORE_INGEST_TOKEN`    | Bearer token for the ingest POST (`--post` only, required).                                               |
| `LORE_TRACE_TIMEOUT_MS`| Timeout for each `run`, in ms. Default 120000. CI sets 600000 for cold runners.                           |
| `LORE_TRACE_LIST_TIMEOUT_MS`| Timeout for `list`, which walks the whole suite, in ms. Default 1800000. A timeout stops the command's whole process group and reports `timed out after …`. |
| `LORE_DB_HOST`         | If set, the binary **refuses to run** — trust-boundary parity with the TS runner: repo commands execute only in a trusted sandbox (CI/local), never the shared server. |

## Run

```bash
cd /path/to/repo          # any repo with .lore/test-commands.yml
lore-code-trace           # print the report to stdout
LORE_API_URL=https://lore-api.example.com \
LORE_INGEST_TOKEN=... \
lore-code-trace --post    # run + ingest
```

## Build

No Makefile or npm script — plain `go build`:

```bash
cd apps/lore-code-trace
go build -o lore-code-trace .
go test ./...
```

Release builds are cross-compiled in the **lore-api image**'s `gobuilder` stage
([`apps/lore-api/Dockerfile`](../lore-api/Dockerfile)) for
`linux-amd64`, `linux-arm64`, `darwin-amd64`, `darwin-arm64` with
`CGO_ENABLED=0 go build -ldflags="-s -w"`, plus a `checksums.txt`. The server
serves them unauthenticated at `GET /dist/lore-code-trace/<os>-<arch>`
(route: [`apps/lore-api/src/transport/routes/dist/dist.ts`](../lore-api/src/api/routes/dist/dist.ts));
each repo's `lore-tests.yml` downloads the binary from there, verifies the
checksum, and runs it — so a change under `apps/lore-code-trace/**` must
rebuild + redeploy lore-api, or CI keeps downloading the old binary
(`build-lore-api.yml` path-filters on this directory for exactly that reason).

## Boundaries

- Runs the **whole suite** — no diff-scoped or single-test mode; per-file runs
  are the finest granularity, so every descriptor in a file shares that file's
  pass/fail + coverage.
- A run-whole entry (no `list`) is skipped and never run: it reports nothing
  per test, and its siblings report as usual.
- Requires a git checkout with an `origin` remote (that is where the `repo`
  slug comes from) and a `sh` on PATH (commands run via `sh -c`).
- It orchestrates and normalizes only: descriptor↔spec binding, graph writes,
  and coverage semantics live server-side (`ingestTestReport`).
