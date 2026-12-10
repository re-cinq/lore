# Contract: Project Test-Command Manifest

The wire contract for [`project-test-interface`](../spec.md). An
**optional**, per-repo, language-neutral capability manifest: when a repo
declares it, Lore uses the project's own test runner as the authoritative
source of test discovery and per-test coverage instead of inferring tests
from file patterns. Absent the manifest, the feature falls back to
pattern detection + bulk LCOV upload.

The project knows its own runner; this contract is the thin, stable
boundary between Lore and that runner. Two commands, deterministic
machine-readable output, **zero LLM**.

## Where it's declared

Either (repo settings win over the file):

- `.lore/test-commands.yml` in the repo root, or
- `lore.repos.settings.test_commands` (settings UI / DB).

```yaml
# .lore/test-commands.yml
list: "npm run -s test:list-json"          # optional; omit for a run-whole suite
run:  "npm run -s test:run-json -- {selector}"
coverage_format: "lcov"          # optional; lcov | cobertura | json
cwd: "."                         # optional; subdir for monorepo packages
path_prefix_strip: ""            # optional; make coverage paths repo-relative
related: "npm run -s test:related-json -- {base}"  # optional; affected test files
run_many: "npm run -s test:run-many-json"           # optional; json only; many files at once
```

Two more optional fields tell `lore-code-trace affected` how to pick tests:

- `list_files` — a command printing only the test files, as a JSON array of repo-relative paths (after `path_prefix_strip`, as with `list`'s `file`); `affected` uses it instead of `list` when present, because it needs file names, not every test.
- `run_all_when` — a list of globs; a changed path matching one makes `affected` answer `null` (run everything), e.g. the build file or the test setup.
- `test_dirs` — a map from a source folder prefix to the test folder prefix that holds its tests, for layouts where tests do not sit beside the code. The longest matching prefix wins.

```yaml
# Maven: tests live under src/test/java, mirroring src/main/java
run: "mvn -q test -Dtest={selector}"
run_all_when: ["pom.xml", ".mvn/**"]
test_dirs:
  "src/main/java/": "src/test/java/"
```

## `affected` — which test files a change needs

`lore-code-trace affected --base <ref>` compares the checkout with `<ref>` and
prints ONE JSON value on stdout: the sorted, repo-relative test files to run, or
`null`, meaning run everything (a `run_all_when` hit, a failing `list`, or an
entry that runs the whole suite).

```jsonc
["src/auth/auth.test.ts", "src/db/pool.test.ts"]   // run these files
null                                               // run everything
```

`lore-code-trace --affected --base <ref>` runs those files through the manifest's
own `run` (or `run_many`) and posts nothing. No affected file runs nothing and
succeeds; `null` runs every test; a failing selected test fails the command, so a
draft pull request's job can gate on it.

`run` is the only required field. A suite that runs whole and cannot honestly
enumerate or select individual tests (e.g. a packed-tarball browser pipeline)
declares just `run` — no `list`, no `{selector}`, no `coverage_format`:

```yaml
# a run-whole suite (no per-test list or coverage)
run: "npm run consumer"
```

Such an entry is kept as a run-whole entry rather than rejected; an unknown
`coverage_format` is ignored rather than dropping the entry, and an entry with
no usable `run` is skipped without discarding its valid siblings. Polyglot
monorepos may declare a list of manifests, each with its own `cwd`. ([validated by TestParseManifestAcceptsMultiEntryManifest @0dfa59d9](apps/lore-code-trace/manifest_acceptance_test.go#L13))

`lore-code-trace` reports every entry of such a list in one report, and nothing
for a run-whole entry: with no `list` it has no tests to enumerate, so the
binary skips it with a log line and never runs it, and every sibling's tests and
results are reported as before. ([validated by TestRunReportsTheSiblingsOfARunWholeEntry @7c511912](apps/lore-code-trace/main_test.go#L59), [validated by TestBuildCombinedReportSkipsARunWholeEntryWithoutRunningIt @1537f03d](apps/lore-code-trace/main_test.go#L77))

## `tests.list` — enumerate available tests

Lore runs the `list` command in `cwd`. The command MUST print JSON to
stdout: an array of test descriptors. Exit 0 on success.

```jsonc
// stdout
[
  { "id": "mcp-server/src/local-runner.test.ts::claims pending task",
    "name": "claims pending task before GKE picks it up",
    "file": "mcp-server/src/local-runner.test.ts",
    "startLine": 88, "endLine": 121,
    "suite": ["local-runner", "claim"],              // optional; describe/class chain, outermost→innermost
    "spec": "specs/local-task-runner/spec.md#14",   // optional; one anchor
    "passed": true }                                 // optional snapshot
]
```

| Field | Required | Meaning |
|-------|----------|---------|
| `id` | yes | **Runner-native node id** — the project's own stable selector (pytest `path::Class::test`, vitest file+name, Go `TestX`); opaque to Lore; accepted verbatim by `tests.run`. |
| `name` | yes | Human-readable test title → `TestChunk.test_name` |
| `file` | yes | Repo-relative path (after `path_prefix_strip`) |
| `startLine`/`endLine` | no | 1-based line **range** of the test → `TestChunk.start_line`/`end_line`; omitted when the runner can't report it |
| `suite` | no | Enclosing `describe`/class chain, **outermost→innermost** → one nested `TestSuite` per element (`xid = repo\|file_path\|suite_chain`), `TestChunk.suite` → innermost. A suite name resolving to a spec anchor sets `TestSuite.spec` (`VALIDATES_SPEC`). Omitted for flat/un-nested tests. |
| `spec` | no | **One** `path#ordinal` anchor → a single `Statement` *or* `AcceptanceCriterion` the test validates. **Stamped by generation**; seeds the one-to-one `VALIDATED_BY` (`generated-provenance`). Absent for human/legacy tests. |
| `passed` | no | Pass/fail snapshot if listing also ran the test |
| `runnerId` | no | Unambiguous execution identity, distinct from the historical selector. The Vitest adapter uses `JSON.stringify([repoRelativeFile, projectName, nativeCaseId])`. Discovery can supply identity without proving execution. |
| `execution` | no | Actual per-case `{status, location?, expectedFailure, fileCaseCount?}` from a settled run. Status is `passed`, `failed`, `skipped`, `pending` or `unknown`; location has positive 1-based `line` and `column`. `fileCaseCount` is the complete native file snapshot size, including all projects, parameterized cases and skips. Expected failures remain explicit. Missing metadata, absent complete-file counts and aggregate file success cannot prove that a case executed. |

When a change narrows a `lore-code-trace --post` run to some test files, the
runner writes them on the command's stdin, one per line (the paths `run_many`
gets), and sets `LORE_LIST_FROM_STDIN=1`. A `list` MAY then list only those
files; one that ignores both lists every test, and the runner keeps the files
in scope. With every test in scope, and for `lore_list_tests`, neither is set.
A narrowed run with no test file in scope runs no `list` at all.

Effect: seeds/authoritative-sources `TestChunk` nodes (`xid` = runner-native
`id`, `test_name`, `file_path`, line range) regardless of language or
file-name convention; when `suite` is present, the nested `TestSuite` chain
(+ `TestChunk.suite`, + `TestSuite.spec` for spec-anchored suite names);
when `spec` is present, also the one-to-one `VALIDATED_BY` link.

## `tests.run` — run one test, return covered code + pass/fail

Two callers substitute into `{selector}` before executing the `run` command in `cwd`:

- **`lore-code-trace` (CI)** — substitutes the **repo-relative test file** (e.g.
  `src/auth/auth.test.ts`). Coverage is file-level: it runs the command once per
  distinct `file` from `tests.list`, then fans the result onto every descriptor in
  that file. The file path after `path_prefix_strip` is what gets substituted, so
  it must be repo-relative.
- **`lore_run_test` (MCP)** — substitutes the **descriptor id** — the runner-native
  node id returned by `tests.list` (e.g. `src/auth/auth.test.ts::logs in` for
  vitest, `tests/test_auth.py::TestAuth::test_login` for pytest). The id's file
  component must be repo-relative.

The `run` command **must accept both shapes**: a bare file path from CI and a
full descriptor id from `lore_run_test`. The command MUST produce coverage output
and emit, per `coverage_format`:

- `lcov` / `cobertura`: the coverage report on stdout (scoped to the run);
- `json`: `passed` + a **list of covered chunks**.

JSON runners may additionally return `tests[]`, a complete file snapshot with
the descriptor fields above and settled execution metadata. The CI orchestrator
joins discovery and execution by unique `runnerId`, requiring matching file,
name, suite and location. Missing or inconsistent identities remain unknown;
discovery cannot supply passing proof. Parameterized and skipped siblings remain
in the snapshot, including when only one sibling selected the file for a delta.
Every enriched chunk contains complete files. Ingestion rejects a file fragment
whose advertised count differs from the incoming snapshot size; it cannot replace
a failed sibling with a passing fragment. Legacy snapshots without complete-file
counts remain usable by existing consumers and unproven for automatic completion.
Coverage remains file-level. Legacy runners keep their aggregate result behavior,
but automatic behavioral completion requires explicit ordinary per-case passes.

```jsonc
// coverage_format: "json"  (stdout)
{
  "passed": true,
  "covered": [
    { "file": "mcp-server/src/local-runner.ts", "startLine": 42, "endLine": 58 },
    { "file": "mcp-server/src/local-runner.ts", "startLine": 71, "endLine": 73 }
  ]
}
```

Effect: upserts one `Coverage` node (`xid = repo|test_file|test_name`) +
`HAS_COVERAGE` from the `TestChunk`, and a `COVERS` edge to each
overlapping `CodeChunk` — the **execution-verified** evidence tier — on
demand, without a full-report upload. `passed: false` on a validating
test raises the **`violated`** signal (after the flaky guard).

### Browser suites

A browser suite answers `covered: []` unless its run adapter measures coverage. A Chromium suite can: Playwright's `page.coverage` reports the V8 ranges a test ran, the build writes hidden source maps (no `sourceMappingURL` comment, so the served bundle is unchanged), and `v8-to-istanbul` maps the ranges back to source lines. The adapter merges them per spec file and prints contiguous `{file, startLine, endLine}` ranges in `covered`. Declare `run_many` when the suite holds fixed ports, so every file runs in one process. Otto's `scripts/lore-run-playwright.mjs` and `apps/web/tests/browser/test.ts` are the reference. Without such an adapter the empty `covered` is still posted on every delta, because a test with no coverage may depend on any change.

## `tests.run_many` — run many test files at once (optional, `json` only)

Reads the test files to run on stdin, one per line (paths as `list` reports
them), and prints one JSON object keyed by file whose values have the shape
`run` prints for one file: `{"<file>": {"passed": true, "covered": [...]}}`.
`lore-code-trace` sends the whole selection through it instead of running `run`
once per file, so the runner boots once per batch rather than once per file. A
file the answer leaves out is skipped, as a failed `run` is. A non-zero exit or
output that is not that object makes it run `run` per file instead. `run` stays
required: `lore_run_test` runs one test through it.

## `tests.related` — name the test files a change affects (optional)

`{base}` is the commit Lore last ingested. The command prints a JSON array of
the test files (paths as `list` reports them) the change from `{base}` to
`HEAD` affects, or `null` when it reaches every test. `lore-code-trace --post`
then runs only those files; with no `related`, a non-zero exit, unparseable
output, no recorded commit, one it cannot reach, or `--full`, it runs every
file. A vitest repo answers with `vitest list --changed {base} --filesOnly --json`.

## Behaviour & guarantees

| Aspect | Rule |
|--------|------|
| Determinism | Output parsed deterministically; **no LLM** anywhere in this path |
| Idempotency | `tests.run` for the same `(id, commit)` re-upserts the same `Coverage`/`COVERS` |
| Failure | Non-zero exit or unparsable stdout ⇒ the unit logs + skips that test; never blocks ingest or other units |
| Timeout | Each invocation is bounded (default 120s, configurable); a timeout is a skip, logged |
| Path normalization | The command emits repo-relative paths (`cwd` + `path_prefix_strip` help); unmatched paths drop with a logged count |
| Flaky guard | A failing test is confirmed (N consecutive failures **or** a re-run confirm) before `violated` is raised |
| Fallback | No manifest ⇒ pattern-based `isTestFile` discovery + bulk LCOV upload (`POST /api/repos/:o/:r/coverage`) |

## Trust boundary (security)

Running project-declared commands is **opt-in and sandboxed**:

- Executed only in **trusted contexts** — the local developer machine
  (`scripts/trace/*` CLIs / stdio MCP), the **repo's own CI**, or the
  **ephemeral claude-runner Job pod** (already runs the repo's
  lint/typecheck/tests). **Never** arbitrary command execution on the
  long-lived shared MCP/agent services.
- The shared services consume only the *output* (posted via
  `POST /api/repos/:o/:r/test-report` or `…/coverage`), or proxy the graph
  write for an MCP tool whose command ran in the caller's sandbox.
- A confined cluster sandbox for opt-in execution is a deferred follow-up
  (F-cluster-sandbox).

## Ingest endpoints (CI / trusted sandbox → Lore)

- `POST /api/repos/:o/:r/test-report` — `{ commit, branch, tests[], results[] }`
  (the combined `tests.list` + `tests.run` output) → graph update. Every
  `covered[]` is the standard JSON list `{ file, startLine, endLine }`.
- `POST /api/repos/:o/:r/coverage` — bulk. **Canonical body is the same
  standard JSON list** `{ file, startLine, endLine }` (optionally grouped
  per test); LCOV/Cobertura are also accepted and normalized to it.
  Idempotent on `commit`.

The covered-chunk shape is identical everywhere — `tests.run` output, the
`test-report` `covered[]`, and the bulk `/coverage` body all use
`{ file, startLine, endLine }`. LCOV/Cobertura are input formats Lore
normalizes into this one shape.

## MCP tools

`lore_list_tests` / `lore_run_test` / `query_trace` (see [`../spec.md`](../spec.md)) run
the commands in the caller's sandbox and update the graph through the MCP
server; the shared GKE server refuses to execute and returns a
"run in CI / locally" error.

## Closed-loop drift re-verification

When a `CodeChunk` drifts and a covering test exists, Lore MAY (when the
manifest is present and re-verify is enabled) call `tests.run` on just
that test to refresh its `Coverage` and confirm whether the
`Statement → … → CodeChunk` link still holds — turning a drift flag into a
re-checked fact, still with zero LLM.

## Example manifests

```yaml
# Node / Vitest
# {selector} = test file from CI (e.g. src/auth.test.ts), or descriptor id from lore_run_test
# vitest accepts a file path or a "file > test name" id as its first positional argument
list: "vitest list --reporter=json"
run:  "vitest run {selector} --coverage --coverage.reporter=lcov"
coverage_format: "lcov"
```

```yaml
# Python / pytest
# {selector} = test file from CI (e.g. tests/test_auth.py), or id from lore_run_test (e.g. tests/test_auth.py::TestAuth::test_login)
# pytest accepts a file path or a node id — both are valid positional arguments
list: "pytest --collect-only -q --json"
run:  "pytest '{selector}' --cov --cov-report=lcov:/dev/stdout"
coverage_format: "lcov"
```

```yaml
# Go (per-file aggregate — lore-code-trace passes the test file; lore_run_test passes a TestXxx name)
# Use a wrapper script that dispatches on the selector shape:
#   - file path (ends in .go) → derive the package and run all tests in it
#   - function name → pass directly to -run
list: "go test ./... -list '.*' -json"
run:  "bash -c 'if [[ \"{selector}\" == *.go ]]; then go test -coverprofile=/tmp/lore-cov.out ./$(dirname \"{selector}\")/... && cat /tmp/lore-cov.out; else go test -run \"{selector}\" -coverprofile=/tmp/lore-cov.out ./... && cat /tmp/lore-cov.out; fi'"
coverage_format: "go-cover"
```
