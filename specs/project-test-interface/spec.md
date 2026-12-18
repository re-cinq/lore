# Feature Specification: Project Test Interface

| Field          | Value                                              |
|----------------|----------------------------------------------------|
| Feature        | Project Test Interface                             |
| Status         | In Progress                                          |
| Created        | 2026-06-05                                         |
| Owner          | Platform Engineering                               |
| Supersedes     | `coverage-ingestion` (absorbs its bulk-upload endpoint + parsers) |
| Feeds          | [`spec-traceability-graph`](../spec-traceability-graph/spec.md) — seeds `TestChunk`/`Coverage`/`COVERS`, the `violated` signal, and the `VALIDATED_BY` link |
| Wire contract  | [`contracts/test-commands.md`](./contracts/test-commands.md) |

Project Test Interface lets a repo declare a small, language-neutral test-command manifest (`list` and `run`) so Lore consumes the project's own authoritative test discovery and per-test coverage — feeding the traceability graph deterministically instead of guessing tests by file-name pattern.

> **Cutover note (2026-06-29):** the mcp ingest endpoints described below —
> `POST /api/repos/:o/:r/test-report` and `…/coverage` — have been **removed**.
> The manifest contract (`list`/`run`, `contracts/test-commands.md`) is unchanged,
> but the orchestration + ingest moved to the portable **`lore-code-trace`** Go binary
> (`apps/lore-code-trace`): it runs the manifest in CI, parses json/lcov/cobertura to
> canonical ranges itself, and POSTs the report to the Floor **`ci-tests`** hook
> (`POST /api/webhook/ci-tests` → `internal.ingest.spec_trace`, kind `test-report`).
> The acceptance criteria below and their inline `validated by` links to the old route
> tests are historical and pending a re-link pass.

## Problem Statement

The traceability graph needs to know a repo's tests, what code each test
covers, and whether each test currently passes. Inferring this is lossy:

- **Test discovery by file-name pattern** (`isTestFile`) is language-
  specific and misses non-conventional layouts; it can't enumerate the
  individual test cases inside a file.
- **Bulk LCOV upload** (the deferred `coverage-ingestion` design) is
  coarse (per-file aggregate for some tools) and CI-coupled.
- **Nothing tells Lore which test validates which spec statement**
  authoritatively, nor **whether that test passes** — so a spec claim can
  be silently false (its test is red) with no signal distinct from drift.

The project already knows its own tests and runner. Lore should consume
that knowledge through a thin, stable, language-neutral interface rather
than guess.

## Solution

An optional, per-repo **test-command manifest** declaring two commands,
plus the bulk report endpoint absorbed from `coverage-ingestion`. All
output is deterministic and machine-readable; **zero LLM** anywhere in
this path.

- **`tests.list`** → enumerate the repo's tests as descriptors.
- **`tests.run <id>`** → run one test with coverage; return pass/fail +
  the covered code chunks.
- **`lore-code-trace` binary** (`apps/lore-code-trace`) → in CI (or any trusted
  sandbox) it runs the manifest, parses json/lcov/cobertura coverage to canonical
  `{file, startLine, endLine}` ranges **itself**, chunks at 512 KB, and POSTs the
  combined report to the Floor **`ci-tests`** ingress (`POST /api/webhook/ci-tests`)
  to update the graph. (The former mcp `/coverage` + `/test-report` routes — and the
  server-side LCOV/Cobertura parsers — were removed in the cutover; the binary owns
  parsing now.)

Lore consumes the output and updates the [traceability
graph](../spec-traceability-graph/data-model.md): seed `TestChunk`,
upsert `Coverage` + `COVERS`, set the `VALIDATED_BY` link when a
descriptor carries a spec anchor, and raise `violated` when a validating
test fails.

**Execution is sandboxed; Lore never runs project code on its long-lived
services.** Three trusted execution contexts run the commands — the local
dev machine, the repo's CI, and the ephemeral claude-runner Job pod
(which already runs the repo's lint/typecheck/tests during validation).
The shared GKE MCP + agent services only *ingest* results.

### Design decisions (locked)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Pass/fail signal | `tests.run` returns `passed`; a **failing validating test** raises **`spec-violated`** (claim currently broken) — distinct from `drifted` (code changed) | A red test on a statement is a different, stronger signal than drift; both must be visible |
| Spec anchor | Descriptor `spec` = **one** `path#ordinal` anchor → a single `Statement` *or* `AcceptanceCriterion` (one-to-one) | The graph links per statement/criterion; one test declares the one thing it validates |
| Selector / `id` | **Runner-native node id** (pytest `path::Class::test`, vitest file+name, Go `TestX`), opaque to Lore | The project owns its runner; Lore passes the id back verbatim; it's the `Coverage` idempotency key |
| Scope | **Supersedes `coverage-ingestion`** — owns the command interface *and* the bulk upload endpoint + LCOV/Cobertura parsers | One feature owns the whole test+coverage interface |
| Build cost | **Zero-LLM**, deterministic parse | Cheap, local, reproducible |
| Manifest location | `.lore/test-commands.yml` or `lore.repos.settings.test_commands` (settings win); polyglot list with per-`cwd` | Project-declared, monorepo-friendly |
| Idempotency | `(id, commit)` for per-test; `commit` for bulk | CI retries / re-runs don't duplicate |
| Timeout | Bounded per invocation (default 120s) → **skip** the test, logged | A hang never blocks ingest or siblings |
| Trust boundary | Commands run **only** in a trusted sandbox (local / CI / claude-runner pod); the long-lived shared services **refuse to execute** | Running arbitrary project code on shared infra is a security boundary |
| Fallback | No manifest → pattern-based `isTestFile` discovery + bulk LCOV upload | Graceful degradation; the feature still works |
| Flaky guard | A failing test is confirmed (N consecutive failures **or** a single re-run confirm) before `violated` is raised | A flaky red shouldn't permanently mark a spec violated |
| Onboarding check | The `onboard` task **checks for the manifest** and, when absent, detects the toolchain and **scaffolds a suggested `.lore/test-commands.yml` + `lore-tests.yml`** in the onboarding PR (opt-in: the repo merges or drops it) | Surface the optional capability at onboarding instead of leaving it undiscovered; declining = documented fallback |
| UI setup prompt | The web UI offers a **generic, language-agnostic prompt** the developer runs with Claude in the repo; Claude inspects the actual toolchain and **implements the two commands + writes the manifest** to the contract | Robust for any language the per-toolchain templates miss; the model reads the real project rather than Lore guessing |

## User Experience

### Onboarding check (surfaces the optional capability)

The `onboard` task adds a step that checks whether the repo declares a
test-command manifest and, if not, detects the toolchain and proposes one
in the onboarding PR — so the optional interface is offered, not buried.

```
$ lore onboard re-cinq/lore

> Detecting toolchain… package.json + tsconfig.json — Node/TS + Vitest
> Test interface: no .lore/test-commands.yml found.
  Scaffolding (optional — review & keep, or drop this file):
    .lore/test-commands.yml         (suggested tests.list / tests.run)
    .github/workflows/lore-tests.yml (runs them on push/PR → POSTs to Lore)

  Merge to enable authoritative test discovery + per-test coverage
  (execution-verified links + the spec-violated signal).
  Skip it and Lore falls back to pattern detection + bulk coverage upload.

  PR: https://github.com/re-cinq/lore/pull/N
```

- The check is **idempotent**: a repo that already declares a manifest
  (file or `lore.repos.settings.test_commands`) is reported "test
  interface: configured" and nothing is scaffolded. ([validated by `omits .lore/test-commands.yml from the onboarding ticket and keeps .github/workflows/lore-tests.yml owed when lore.repos.settings.test_commands is declared` @d6c6b4dc](apps/lore-api/src/work/repo/repo-onboard-test-interface.acceptance.test.ts#L21), [validated by `omits .lore/test-commands.yml from the update onboarding ticket when onboarding_pr_merged is true and settings.test_commands is declared` @25e7d2f4](apps/lore-api/src/work/repo/repo-onboard-test-interface.acceptance.test.ts#L62), [validated by `still owes .lore/test-commands.yml when only another repository's lore.repos.settings declares test_commands` @b1ae4aef](apps/lore-api/src/work/repo/repo-onboard-test-interface.acceptance.test.ts#L108), [validated by `still owes .lore/test-commands.yml when lore.repos.settings.test_commands is null` @49b47a72](apps/lore-api/src/work/repo/repo-onboard-test-interface.acceptance.test.ts#L124), [validated by `refuses the onboarding and writes no task when reading lore.repos.settings fails` @c6db9020](apps/lore-api/src/work/repo/repo-onboard-test-interface.acceptance.test.ts#L136), [validated by `logs test interface: configured and scaffolds neither test-interface file when .lore/test-commands.yml and .github/workflows/lore-tests.yml are both present` @d56fe2c4](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L29), [validated by `logs test interface: configured and scaffolds neither test-interface file when settings.test_commands and .github/workflows/lore-tests.yml are both present` @69faeca0](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L59), [validated by `does not log test interface: configured when settings.test_commands is present without .github/workflows/lore-tests.yml` @2ae7be0b](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L91), [validated by `does not log test interface: configured and still enrols when reading .github/workflows/lore-tests.yml fails` @515a448b](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L123), [validated by `does not log test interface: configured when reading the repository settings fails` @2308e55e](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L150), [validated by `does not log test interface: configured when settings.test_commands is null and no manifest file exists` @d357f70b](libs/shared/src/work/onboard/enrol-test-interface.acceptance.test.ts#L174))
- Polyglot monorepos get one suggested manifest entry + one
  `lore-tests.yml` per detected toolchain, each scoped to its subdir.
- Declining (not merging the scaffold) is a first-class outcome — the
  feature runs in fallback mode, no error.

### UI setup prompt (language-agnostic — Claude implements the commands)

The web UI surfaces a **generic, copy-pasteable prompt** (a "Set up test
commands" action on the repo's specs/coverage page and in the onboarding
result). The developer runs it with Claude Code **in their project**;
Claude detects the toolchain itself and implements the two commands +
writes the manifest to the contract. The prompt names no language — it
instructs Claude to discover the runner — so it works anywhere the
per-toolchain templates don't. ([validated by `renders TestCommandsSetup with the copyable setup prompt on the repo specs view` @a3e58b08](apps/web-ui/src/app/repos/[owner]/[repo]/specs/SpecListView.acceptance.test.tsx#L17), [validated by `renders TestCommandsSetup with the copyable setup prompt when the repo has no specs` @657bf127](apps/web-ui/src/app/repos/[owner]/[repo]/specs/SpecListView.acceptance.test.tsx#L36), [validated by `renders TestCommandsSetup with the copyable setup prompt in the repo onboarding status` @f3ede021](apps/web-ui/src/app/repos/[owner]/[repo]/OnboardingChecks.acceptance.test.tsx#L10), [validated by `renders TestCommandsSetup with the copyable setup prompt on the onboard view` @98829939](apps/web-ui/src/app/onboard/OnboardTestCommandsSetup.acceptance.test.tsx#L18))

> **Prompt (rendered by the UI, copy to run with Claude in your repo):**
>
> "Set up the Lore test-command interface for this project. Detect the
> test framework and coverage tooling from the repo (build files, config,
> existing scripts). Implement two commands that emit the exact JSON
> shapes in `.lore/test-commands.yml`'s contract:
> 1. a **list** command that prints a JSON array of
>    `{id, name, file, startLine, endLine, spec?}` — one entry per test,
>    where `id` is the framework's native, stable node id;
> 2. a **run** command taking one `id` that runs only that test with
>    coverage and prints `{passed, covered:[{file, startLine, endLine}]}`.
>
> Add any thin wrapper scripts needed (e.g. a reporter or a small adapter)
> so the output is exactly those shapes with repo-relative paths. Write
> `.lore/test-commands.yml` with `list`, `run` (using `{selector}`), and
> `coverage_format`. Verify by running both commands and checking the JSON
> parses. Do not change test behaviour."

- The prompt is **stored once** (a template the UI renders) and is also
  exposed as a `/lore-test-commands` skill for in-terminal use — same
  text, two surfaces.
- Output conforms to [`contracts/test-commands.md`](./contracts/test-commands.md);
  the developer reviews/commits the result like any change.
- This is the **generic** path; `onboard`'s per-toolchain scaffold is the
  fast path for the common stacks. Either yields a conformant manifest.

### Declaring the manifest

```yaml
# .lore/test-commands.yml
list: "npm run -s test:list-json"
run:  "npm run -s test:run-json -- {selector}"
coverage_format: "lcov"      # lcov | cobertura | json
cwd: "."                     # optional; per-package for monorepos
```

### Generated-test flow (the link arrives for free)

The implementation/feature task is instructed to stamp the spec anchor it
implements onto each test it writes. `tests.list` then surfaces it, so
discovery alone establishes the `VALIDATED_BY` link:

```
$ npm run -s test:list-json | jq '.[0]'
{
  "id": "mcp-server/src/local-runner.test.ts::claims pending task",
  "name": "claims pending task before GKE picks it up",
  "file": "mcp-server/src/local-runner.test.ts",
  "startLine": 88, "endLine": 121,
  "spec": "specs/local-task-runner/spec.md#14",   # stamped at generation
  "passed": true
}
→ graph: Statement#14 —VALIDATED_BY(generated-provenance)→ TestChunk(…::claims pending task)
```

### Run one test, get its coverage

```
$ npm run -s test:run-json -- "mcp-server/src/local-runner.test.ts::claims pending task"
{ "passed": true,
  "covered": [ { "file": "mcp-server/src/local-runner.ts", "startLine": 42, "endLine": 58 } ] }
→ graph: TestChunk —HAS_COVERAGE→ Coverage —COVERS→ CodeChunk(local-runner.ts:42-58)  [execution-verified]
```

### Violated vs. drifted (two distinct signals)

```
test passes, code changed     → ⚠ drifted        (re-verify the statement)
test FAILS, validates stmt    → ⛔ spec-violated  (the claim is currently false)
```

### Claude in-loop (via MCP)

A generating/dev agent verifies its own work without a CI round-trip:
`lore_list_tests` → write code+test → `lore_run_test <id>` → the statement turns
`execution-verified` (or `spec-violated` if red). Execution happens in the
agent's sandbox; the graph update is proxied through the MCP server.

## Architecture

```
┌──────  Trusted sandbox: CI  |  local dev (stdio MCP/CLI)  |  claude-runner pod  ──────┐
│  tests.list / tests.run <id>   (project's own runner; the only place code executes)   │
│  ── CI: lore-tests.yml runs the lore-code-trace binary, which orchestrates them ──┐   │
│       and parses json/lcov/cobertura → canonical { file, startLine, endLine }      │   │
└────────────────────────────────────────────────────────────────────────────────────┼─┘
                                                                                       ▼ HTTPS (bearer)
┌────────────────────────────  Floor ci-tests hook (GKE, long-lived)  ───────────────────┐
│  POST /api/webhook/ci-tests  { repo, commit, branch, tests[], results[] }              │
│       → internal.ingest.spec_trace (kind test-report) → ingestTestReport              │
│  (mcp MCP tools lore_list_tests / lore_run_test / query_trace still proxy graph reads) │
│     → spec-trace graph units:                                                          │
│         seed TestChunk(range) + VALIDATED_BY (when spec anchor)                        │
│         upsert Coverage + COVERS (by line overlap)                                     │
│         passed=false on a validating test → Statement/AC.violated                      │
│             (no issue: spec-upkeep reads the flag)                                     │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

The shared service **never executes** project commands. If an MCP caller
has no trusted local sandbox (e.g. a call hitting the GKE server directly
with no working tree), `lore_run_test`/`lore_list_tests` return a "run in CI /
locally" error.

## API

### `tests.list` / `tests.run` (project commands)

Wire schemas are defined in
[`contracts/test-commands.md`](./contracts/test-commands.md). Summary:

```jsonc
// tests.list → stdout
[ { "id": "file::name",        // runner-native node id (opaque selector)
    "name": "human title",     // → TestChunk.test_name
    "file": "repo/rel/path",
    "startLine": 88, "endLine": 121,
    "suite": ["Outer", "Inner"],   // optional; enclosing describe/class chain, outermost→innermost → TestSuite nesting
    "spec": "specs/x/spec.md#14",  // optional; one anchor (statement|AC)
    "passed": true } ]             // optional snapshot if list also ran

// tests.run <id> → stdout
{ "passed": true,
  "covered": [ { "file": "repo/rel/path", "startLine": 42, "endLine": 58 } ] }
```

## Data Model

No new persistent store of its own. It populates the [traceability
graph](../spec-traceability-graph/data-model.md):

- `TestChunk` — `test_name`, `file_path`, `start_line`/`end_line` (from
  the descriptor range), `xid` = runner-native `id` (fallback chunk UUID).
- `TestSuite` — one per element of the descriptor's `suite` chain
  (`xid = repo|file_path|suite_chain`), nested via `TestSuite.parent`; the
  `TestChunk` links to the innermost via `TestChunk.suite` (`IN_SUITE`).
  When a suite name resolves to a spec `path`/`path#ordinal` anchor
  (deterministic, same grammar as the test `spec` field), `TestSuite.spec`
  (`VALIDATES_SPEC`) is set — a whole suite declared against a spec.
- `Coverage` (`xid = repo|test_file|test_name`) + `COVERS` edges to
  `CodeChunk` by line overlap.
- `VALIDATED_BY` (one-to-one) from the `Statement`/`AcceptanceCriterion`
  named by the descriptor's `spec` anchor, `evidence = generated-provenance`.
- **`violated` + `violation_reason`** — new predicates added to
  `Statement` and `AcceptanceCriterion` in the traceability data-model;
  set when a validating test fails (confirmed past the flaky guard).

Wire shapes (descriptor + covered chunk) live in the contract.

## File Changes

| File | Change |
|------|--------|
| `shared/src/test-command-manifest.ts` | NEW: Zod schema + loader (`.lore/test-commands.yml` / settings; polyglot list) |
| `shared/src/spec-trace/test-command-runner.ts` | NEW: sandboxed `tests.list`/`tests.run` executor + trust-context gate + timeout/flaky guard |
| `apps/lore-code-trace/` | NEW (Go): the portable orchestrator — runs the manifest, parses json/lcov/cobertura → canonical ranges, chunks, POSTs. (Replaced the deleted mcp `coverage.ts`/`test-report.ts` routes + their parsers.) |
| `apps/floor/src/events/listeners/ci-tests.ts` | NEW: the `POST /api/webhook/ci-tests` ingress → `internal.ingest.spec_trace` (kind `test-report`) → graph fan-out (seeds `TestChunk` + nested `TestSuite` chain). |
| `shared/src/spec-trace/ingest-coverage.ts` | Modify: consume command output, `test-report`, and bulk upload → `Coverage`/`COVERS` |
| `shared/src/spec-trace/drift-check-file.ts` | Modify: `violated` distinct from `drifted`; flaky guard before flagging |
| `mcp-server/src/index.ts` | Modify: register MCP tools `lore_list_tests` / `lore_run_test` / `query_trace` (Zod inputs) |
| `mcp-server/src/routes.ts` | Modify: graph-update proxy for the MCP tools; refuse cluster execution |
| `scripts/onboarding-templates/tests/{node,go,python,rust,java}.yml` | NEW: per-language `lore-tests.yml` CI workflow |
| `scripts/task-types.yaml` (onboard) | Modify: add the **test-interface check** step — detect toolchain, check for an existing manifest, scaffold `.lore/test-commands.yml` + `lore-tests.yml` in the onboarding PR when absent (idempotent; declining = fallback) |
| Generation prompt templates (`scripts/task-types.yaml` / supervisor) | Modify: stamp the `spec` anchor on each generated test |
| `libs/shared/src/work/spec-upkeep/spec-drift-rules.ts` | `decideGraphDrift` reports a `violated` statement to `spec-upkeep`; the planned `spec-violated` issue label was never added |
| `scripts/trace/run-tests.ts` | NEW: local CLI wrapper (`trace:run-tests`) |
| `shared/src/test-command-setup-prompt.ts` (or a prompt template file) | NEW: the single canonical language-agnostic setup-prompt text |
| `web-ui/src/app/repos/[owner]/[repo]/specs/` (+ onboarding result) | Modify: "Set up test commands" action that renders the prompt with copy-to-clipboard |
| `.claude/skills/lore-test-commands/SKILL.md` | NEW: same prompt exposed as a `/lore-test-commands` skill for in-terminal use |
| `specs/coverage-ingestion/spec.md` | Deleted on 2026-06-10, superseded by this spec |
| `specs/spec-traceability-graph/data-model.md` | Modify: add `violated` + `violation_reason` to `Statement` + `AcceptanceCriterion`; add the `TestSuite` node (`parent` nesting, `spec` link) + `TestChunk.suite` |
| `specs/spec-traceability-graph/spec.md` | Modify: point test discovery/coverage at this authoritative spec (contract moved here) |
| `CLAUDE.md` | Modify: document the manifest, the lore-code-trace binary + Floor ci-tests hook, and the MCP tools |

## Acceptance Criteria

1. The manifest (`.lore/test-commands.yml` / `lore.repos.settings.test_commands`) is parsed one entry at a time: `run` is the only required field, so an honest whole-suite entry (no per-test `list`, no `{selector}` in `run`, no `coverage_format`) is kept as a run-whole entry; `list` and `coverage_format` are optional and an unknown `coverage_format` is ignored rather than dropping the runnable entry; an entry with no usable `run` is skipped instead of throwing the whole manifest away, so one non-conforming entry never takes a valid sibling down with it; a polyglot list with per-`cwd` entries is supported; settings win over the file; an absent manifest resolves to null so the caller falls back (pattern detection + bulk upload) with no error. ([validated by `normalizes a minimal valid manifest into a one-element list with defaults` @ab138eca](libs/shared/src/domain/test-command-manifest.test.ts#L11), [validated by `drops an entry with no run command while keeping its valid siblings` @d18cf706](libs/shared/src/domain/test-command-manifest.test.ts#L29), [validated by `accepts a run command without a {selector} placeholder as run-whole` @447feff7](libs/shared/src/domain/test-command-manifest.test.ts#L43), [validated by `keeps the entry with coverage_format undefined when the value is unknown` @562d8a50](libs/shared/src/domain/test-command-manifest.test.ts#L53), [validated by `keeps a valid vitest entry alongside an honest whole-suite entry` @c7c429e1](libs/shared/src/domain/test-command-manifest.test.ts#L64), [validated by `normalizes a polyglot array into one entry per manifest` @d7a7da14](libs/shared/src/domain/test-command-manifest.test.ts#L84), [validated by `preserves a provided cwd and path_prefix_strip` @c0fc0a9b](libs/shared/src/domain/test-command-manifest.test.ts#L104), [validated by `prefers settings over the file when both are present` @7e97a5e6](libs/shared/src/domain/test-command-manifest.test.ts#L168), [validated by `falls back to the file when settings are absent` @b746286a](libs/shared/src/domain/test-command-manifest.test.ts#L174), [validated by `returns null when neither settings nor file declare a manifest` @eb90c573](libs/shared/src/domain/test-command-manifest.test.ts#L164), [validated by `rejects listTests when the manifest entry has no list command` @e74591d6](libs/shared/src/outbound/project/test-runner/test-runner-exec.test.ts#L93), [validated by `reports the entry runs whole when it declares no list command` @72daa3bd](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L203), [validated by `prefers lore.repos.settings.test_commands over .lore/test-commands.yml in lore_list_tests and lore_run_test` @2e5ff523](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L39), [validated by `never runs test_commands carried in a refused (401) settings answer, and falls back to .lore/test-commands.yml` @36ae6c26](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L133), [validated by `never runs test_commands carried in a 404 error body, and falls back to .lore/test-commands.yml` @267e9dc9](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L168), [validated by `falls back to .lore/test-commands.yml when the settings answer is 200 but not JSON` @4b20912c](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L202), [validated by `lists descriptors across all polyglot manifest entries` @5d698cd1](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L225), [validated by `lists only the entries that declare a list command in a polyglot manifest` @e95fa968](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L252), [validated by `selects and executes the matching polyglot manifest entry in its per-entry cwd` @8001d28a](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L277), [validated by `runs a selector that no polyglot entry's cwd claims on the first manifest entry` @fe168d32](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L295), [validated by `TestParseManifestSkipsInvalidEntryWithoutDiscardingValidSiblings@6badf867`](apps/lore-code-trace/manifest_isolation.acceptance_test.go#L13))

2. `tests.list` output is parsed into descriptors `{id, name, file, startLine, endLine, suite?, spec?, passed?}`; each seeds a `TestChunk` with the line range and `test_name`; the runner-native `id` is stored verbatim as the selector. The parser carries the `suite` chain outermost→innermost, drops a `suite` array holding a non-string element, and omits optional fields a descriptor does not declare. ([validated by `parses a descriptor carrying every field` @6a112c27](libs/shared/src/domain/test-report.test.ts#L33), [validated by carries the suite chain outermost to innermost @773cd15b](libs/shared/src/domain/test-report.test.ts#L59), [validated by omits a suite array holding a non-string element @89811d73](libs/shared/src/domain/test-report.test.ts#L69), [validated by omits optional fields a descriptor does not declare @399f744c](libs/shared/src/domain/test-report.test.ts#L77), [validated by `throws when the required %s is missing` @a3627516](libs/shared/src/domain/test-report.test.ts#L93))

2a. A descriptor's `suite` chain seeds one idempotent `TestSuite` per element (`xid = repo|file_path|suite_chain`), nested via `TestSuite.parent` outermost→innermost; the `TestChunk` links to the innermost via `TestChunk.suite`; a suite shared by many tests is created once. When a suite name resolves to a spec `path`/`path#ordinal` anchor, `TestSuite.spec` (`VALIDATES_SPEC`) is set; descriptors with no `suite` still seed the bare `TestChunk` (suites are optional). ([validated by `ingest-test-report.test.ts@70bdf473`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L614), [validated by `ingest-test-report@cb7240a9`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L580), [validated by `links TestSuite.spec to the Spec node when a suite name is a repo-relative spec path` @caefae24](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L16), [validated by `links TestSuite.spec to the Spec node when a suite name is a path#ordinal spec anchor` @41d82ed7](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L46), [validated by `backfills a missing TestSuite.spec on ingest and skips re-upserting TestSuite once unchanged` @75aab8cf](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L69), [validated by `does not link or create a Spec for a suite name whose path climbs out of the repo` @8b208da4](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L121), [validated by `does not link or create a Spec for a suite name that is an absolute path` @44993350](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L138), [validated by `does not let a main-scope suite name reach a branch overlay's Spec through an xid separator` @e5a1e964](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L155), [validated by `rejects the ingest and writes no TestSuite when the Spec upsert errors` @76f2f279](libs/shared/src/work/spec-trace/suite-spec-anchor.acceptance.test.ts#L180))

3. When a descriptor carries `spec`, exactly one `VALIDATED_BY` edge (`evidence = generated-provenance`) is created to the single `Statement` or `AcceptanceCriterion` at that `path#ordinal` anchor. ([validated by `ingest-test-report.test.ts@dad7258b`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L272))

4. `tests.run <id>` output `{passed, covered[]}` upserts one `Coverage` node (`xid = repo|test_file|test_name`) + `COVERS` edges to each overlapping `CodeChunk`; re-running for the same `(id, commit)` is idempotent. A result posted with `covered: null` records no `COVERS` edge rather than failing the whole report. ([validated by `writes the TestChunk and no COVERS edge when a test-report result's covered is null` @b3518ce4](libs/shared/src/work/spec-trace/ingest-spec-trace.test.ts#L98), [validated by `parses passed + a list of covered chunks` @f4a62340](libs/shared/src/domain/test-report.test.ts#L108), [validated by `throws when a covered chunk is missing its line bounds` @e0c10030](libs/shared/src/domain/test-report.test.ts#L124), [validated by `ingest-test-report@1408001b`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L106), [validated by `ingest-test-report@d54b22f6`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L543))

5. The binary reports each test's `passed` (json `passed`, or the run command's exit code for lcov/cobertura); a failing **validating** test then sets `violated=true` + `violation_reason` on its `Statement`/`AcceptanceCriterion` during graph projection (owned by [`spec-traceability-graph`](../spec-traceability-graph/spec.md)), distinct from `drifted`. No `spec-violated` issue is opened and no flaky guard runs first: the weekly `spec-upkeep` line reads the flag through `decideGraphDrift`, which reports the statement with the reason `violated` *(amended 2026-11-13)*. ([validated by flags a violated statement with its section heading and reason @bc9e1a25](libs/shared/src/work/spec-upkeep/spec-drift-rules.test.ts#L150), [validated by `TestBuildReportParsesLcovRunOutput@8d0d3ff9`](apps/lore-code-trace/report_test.go#L53), [validated by `ingest-test-report@56ff490b`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L343), [validated by `ingest-test-report@450004c2`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L385), [validated by `ingest-test-report@4e406d9b`](libs/shared/src/work/spec-trace/ingest-test-report.test.ts#L420))

6. The `lore-code-trace` binary parses coverage in CI: json `{passed, covered[]}` inline, and LCOV (incl. `TN:`) / Cobertura normalized to canonical `{file, startLine, endLine}` ranges with contiguous lines collapsed — so the server ingests canonical chunks only (the bulk `/coverage` endpoint + its server-side parsers were removed in the cutover). A run that reports no coverage is posted as `covered: []`, never `null`. ([validated by `TestBuildReportPostsEmptyCoveredArrayWhenRunReportsNoCoverage@dbf3b11c`](apps/lore-code-trace/report_test.go#L81), [validated by `TestParseLcovCoverageKeepsHitLinesAndCollapsesRanges@29c57b8d`](apps/lore-code-trace/coverage_test.go#L8), [validated by `TestParseCoberturaCoverageKeepsHitLines@04540a16`](apps/lore-code-trace/coverage_test.go#L20), [validated by `TestCollapseRangesSortsAndMergesContiguous@5d59bfb3`](apps/lore-code-trace/coverage_test.go#L34), [validated by `TestParseCoberturaReversedAttributes@a4fcd838`](apps/lore-code-trace/coverage.acceptance_test.go#L11))

7. The binary POSTs `{repo, commit, branch, tests[], results[]}` to the Floor `ci-tests` hook (`POST /api/webhook/ci-tests`, bearer auth); the listener emits `internal.ingest.spec_trace` (kind `test-report`) → `ingestTestReport` performs criteria 2–6 in one pass; idempotent on `commit`.

7a. The `lore-code-trace` binary is served for CI download by the lore-api `/dist/<os>-<arch>` route: `distArtifactFromUrl` resolves an allowed os-arch artifact name (or `checksums.txt`), strips a query string, and rejects an unknown artifact, a non-dist url, or a path-traversal attempt; the handler serves a baked binary as `application/octet-stream` with its byte length, and 404s an artifact missing from the image or an unknown name without touching the filesystem. ([validated by `dist.test.ts@51debdd7`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L10), [`dist.test.ts@48e762de`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L14), [`dist.test.ts@6b26bc99`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L18), [`dist.test.ts@163956fd`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L22), [`dist.test.ts@baee0d66`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L26), [`dist.test.ts@b60ac293`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L30), [`dist.test.ts@80b1c243`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L47), [`dist.test.ts@48d667a2`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L59), [`dist.test.ts@3b393b9c`](apps/lore-api/src/transport/routes/dist/dist.test.ts#L68))

7b. `POST /api/repos/:o/:r/trace/tests-covering` answers, for a list of changed files with their changed line ranges (at most 500, read scope), the sorted, deduplicated test files the traceability graph says cover them, so one call tells CI which tests a pull request reaches. *(amended 2026-11-25, ADR-052)* The coverage is the default branch's, the only one the graph keeps: the route takes no `branch`, one an older `lore-code-trace` still sends is dropped, and the binary sends none. ([validated by returns the deduplicated test files covering every changed file @42e5cd86](apps/lore-api/src/transport/routes/trace/trace-tests-covering-batch.test.ts#L50), [validated by passes each change's ranges to testsCovering and no branch, though an older client names feat/x @4992b0cd](apps/lore-api/src/transport/routes/trace/trace-tests-covering-batch.test.ts#L70), [validated by answers 400 when changes is empty or holds more than 500 entries @94e6c8bd](apps/lore-api/src/transport/routes/trace/trace-tests-covering-batch.test.ts#L87), [validated by answers 401 without a bearer token @e90c345d](apps/lore-api/src/transport/routes/trace/trace-tests-covering-batch.test.ts#L122), [validated by answers 400 when a change or its ranges break the limits @551eecef](apps/lore-api/src/transport/routes/trace/trace-tests-covering-batch.test.ts#L103), [validated by refuses with 403 on every single-repository route when the caller's GitHub permission is one level below what the route needs @d165c2a5](apps/lore-api/src/transport/http/route-levels.acceptance.test.ts#L1190))
8. The whole path is zero-LLM and deterministic; a per-invocation timeout skips the offending test (logged) without blocking ingest or sibling units. The `list` command walks the whole suite and has its own bound, 30 minutes by default; a timeout says so and returns at its deadline. ([validated by `TestBuildReportListsPastThePerTestTimeout@c109d304`](apps/lore-code-trace/report_test.go#L309), [validated by `TestBuildReportStopsListAtListTimeout@99f302de`](apps/lore-code-trace/report_test.go#L335), [validated by `rejects when the list command outlives the timeout` @5b2566e3](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L51), [validated by `rejects when the run command outlives the timeout` @31c51b4b](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L176), [validated by `TestBuildReportSkipsFileWhenRunCommandFails@ad53f580`](apps/lore-code-trace/report_test.go#L185), [validated by `TestBuildReportWithScopeSkipsFailingListEntryAndContinuesSiblings@3b35a760`](apps/lore-code-trace/manifest_isolation.acceptance_test.go#L37), [validated by `TestBuildReportWithScopeSkipsTimedOutListEntryAndContinuesSiblings@6ab67050`](apps/lore-code-trace/manifest_isolation.acceptance_test.go#L69), [validated by `TestBuildReportWithScopeSkipsTimedOutTestRunAndContinuesSiblings@47410f7c`](apps/lore-code-trace/manifest_isolation.acceptance_test.go#L103), [validated by `TestBuildReportWithScopeIsDeterministicAndZeroLLM@c9b256e7`](apps/lore-code-trace/manifest_isolation.acceptance_test.go#L187), [validated by `executes polyglot manifest resolution, listing, and run deterministically with NoLlmProvider active` @9a5d5e0b](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L361))

9. Project commands execute **only** in a trusted sandbox (local dev, the repo's CI, or the claude-runner Job pod); the long-lived shared MCP/agent services never execute them. ([validated by `test-suite.test.ts@b86e0317`](libs/shared/src/outbound/project/test-runner/test-suite.test.ts#L25))

10. MCP tools `lore_list_tests` / `lore_run_test` run the commands in the caller's local sandbox and return their result; `query_trace` is read-only and executes nothing, and the graph is projected by CI; a call with no trusted local sandbox returns a "run in CI / locally" error instead of executing on the cluster. ([validated by `spec-trace-tools.test.ts@7c85a0d2`](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L65), [validated by `returns the descriptors the manifest's list command prints, in a git checkout` @a80f02cb](apps/mcp-server/src/transport/tools/spec-trace/list-tests.local.test.ts#L17), [validated by `returns passed true and the covered range the manifest's run command prints for selector a.test.ts` @a6db5c07](apps/mcp-server/src/transport/tools/spec-trace/run-test.local.test.ts#L15), [validated by `reads the document of spec specs/auth/spec.md through the read cache path` @aaca71c9](apps/mcp-server/src/transport/tools/spec-trace/query-trace.test.ts#L29), [validated by `refuses on the shared server, without running them, commands that lore.repos.settings.test_commands declares` @b239c94b](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L102))

11. The onboarding TICKET owes a per-toolchain `lore-tests.yml` (one per detected toolchain, subdir-scoped for monorepos) that sets up the toolchain, downloads the `lore-code-trace` binary, and runs it `--post` on push to the default branch, never on a pull request, with a full-history checkout and `LORE_API_URL` bound the way `lore-ingest.yml` binds its ingest URL (so it POSTs to lore-api's incremental ingest, never the unset `LORE_WEBHOOK_URL`), authored by the `onboard` line's agent from `LORE_TESTS_INSTRUCTION` only when the file is absent; the Floor commits the ingest workflow itself, even when the repo already carries a `.github` directory (no coarse directory-existence skip), before the line runs. ([validated by owes the test-command manifest and lore-tests.yml with their own instructions, only when absent @791e6e83](libs/shared/src/work/onboard-content.test.ts#L150), [validated by checks out full history so the orchestrator can diff against the last ingested commit @21f28ae1](libs/shared/src/lib/lore-tests-instruction.test.ts#L49))

12. The **test-interface check** (`decideTestInterfaceCheck`) decides what a repo still owes: when no manifest is declared (neither `.lore/test-commands.yml` nor `lore.repos.settings.test_commands`), a suggested `.lore/test-commands.yml` (+ `lore-tests.yml`) — which the onboarding ticket owes as files the `onboard` line's agent authors only when absent; the manifest and the workflow are independent checks — when the manifest is declared but `.github/workflows/lore-tests.yml` is absent, it scaffolds only the workflow file; "configured" requires both the manifest and the workflow to be present; declining the scaffold leaves the repo in documented fallback mode with no error. ([validated by `scaffolds both files when no manifest is declared` @33ec473f](libs/shared/src/domain/test-command-manifest.test.ts#L150), [validated by reports configured when the .lore/test-commands.yml file is declared and the workflow file is present @703f0f83](libs/shared/src/domain/test-command-manifest.test.ts#L162), [validated by `reports configured when settings declare test_commands and the workflow file is present` @8b9f26b5](libs/shared/src/domain/test-command-manifest.test.ts#L172), [validated by `returns false when neither a file nor settings declare a manifest` @1452629f](libs/shared/src/domain/test-command-manifest.test.ts#L188), [validated by `scaffolds only the workflow file when the manifest is declared but lore-tests.yml is absent` @4829a02a](libs/shared/src/domain/test-command-manifest.test.ts#L205))

13. The web UI surfaces a single, language-agnostic **setup prompt** (shown rendered as markdown, its raw markdown copied to the clipboard by the Copy button or by "Copy as Markdown" in its right-click menu, on the repo specs/coverage page + onboarding result, and as the `/lore-test-commands` skill) that names no language; running it with Claude in the repo produces a `.lore/test-commands.yml` + any wrapper scripts whose `list`/`run` output conforms to [`contracts/test-commands.md`](./contracts/test-commands.md). The prompt text is stored once and shared by the UI surface and the skill. ([validated by `renders the setup prompt as markdown: two numbered commands with list and run in bold and no raw asterisks`](apps/web-ui/src/app/repos/[owner]/[repo]/specs/TestCommandsSetup.test.tsx), [validated by `copies the full setup prompt to the clipboard on Copy as Markdown from the right-click menu`](apps/web-ui/src/app/repos/[owner]/[repo]/specs/TestCommandsSetup.test.tsx), [validated by `names no concrete language or test runner` @31ffdd10](libs/shared/src/lib/test-command-setup-prompt.test.ts#L10), [validated by `copies the full setup prompt to the clipboard on Copy click` @52134f8e](apps/web-ui/src/app/repos/[owner]/[repo]/specs/TestCommandsSetup.test.tsx#L41), [validated by `renders "Set up test commands" as the collapsible card summary` @46737072](apps/web-ui/src/app/repos/[owner]/[repo]/specs/TestCommandsSetup.test.tsx#L32), [validated by `is a non-empty string` @90d21dd0](libs/shared/src/lib/test-command-setup-prompt.test.ts#L5), [validated by `exports a byte-identical constant to the shared source` @596bb851](apps/web-ui/src/lib/test-command-setup-prompt.test.ts#L19), [validated by `carries the canonical TEST_COMMAND_SETUP_PROMPT verbatim` @75f092ab](libs/shared/src/lib/lore-test-commands-skill.test.ts#L10))

12. Drift re-verification dispatches a single `tests.run` for the affected test into a trusted sandbox (Claude/MCP, CI, or local) — never the long-lived services. ([validated by `dispatches a single tests.run for the affected selector in a trusted sandbox and returns RunResult` @9451ca4b](libs/shared/src/work/spec-trace/reverify-drift.acceptance.test.ts#L26), [validated by `throws executionRefusal without invoking any project command when LORE_DB_HOST is set` @01798db7](libs/shared/src/work/spec-trace/reverify-drift.acceptance.test.ts#L60), [validated by `refuses before reading the manifest when LORE_DB_HOST is set` @ae876ba8](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L15), [validated by `refuses a blank selector %j without running the project command`](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L41), [validated by `refuses when the checkout has no test-command manifest` @b3715bee](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L59), [validated by `rejects rather than reporting a pass when the run command exits non-zero` @77aee7c1](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L69), [validated by `rejects when the run command does not emit JSON` @5ae0e577](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L82), [validated by `does not report a pass when the run command answers a non-boolean passed` @6a283fa7](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L92), [validated by `refuses a selector carrying shell command substitution without executing it` @78a67b65](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L123), [validated by `rejects rather than hanging or passing when the run command exceeds the timeout` @bbc444b2](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L142), [validated by `refuses from process.env when the caller passes no env and LORE_DB_HOST is set` @0e97143b](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L193), [validated by `refuses a selector that closes the manifest's quotes to run a second command` @ef6e852e](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L209), [validated by `refuses a selector carrying a %s against an unquoted placeholder` @d87c6d61](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L229), [validated by `refuses a selector carrying a %s without running the project command` @c537779a](libs/shared/src/work/spec-trace/reverify-drift.test.ts#L276))
13. This spec supersedes `coverage-ingestion`, whose spec file was deleted on 2026-06-10; the traceability spec + contract point at this spec as authoritative for test discovery and coverage *(amended 2026-11-13)*.

14. `substituteSelector` replaces every `{selector}` placeholder in the manifest's `run` command with the given value, leaving a `{selector}` that occurs inside the substituted value itself intact. Two callers use this function with different values: the `lore-code-trace` binary (CI) passes the **repo-relative test file** (e.g. `src/auth/auth.test.ts`), running once per distinct file and fanning the result onto every descriptor in that file; `lore_run_test` (MCP) passes the **runner-native descriptor id** (e.g. `src/auth/auth.test.ts::logs in`). The `run` command must accept both shapes. ([validated by `replaces every {selector} placeholder with the runner-native id` @4c98f6bb](libs/shared/src/domain/test-command-manifest.test.ts#L194))

15. Vitest descriptors MUST preserve the runner's native case identity, literal suite chain and declaration location. `runnerId` is `JSON.stringify([repoRelativeFile, projectName, testCase.id])`, so repeated titles and separate projects remain distinguishable while the existing descriptor `id` stays compatible. Expected-failure mode MUST remain explicit in execution metadata. ([validated by records native id -123_0_0, line 8 and the literal suite name for a passed case @43a42e45](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L44), [validated by keeps expected failure explicit and gives projects node and browser different runner ids @84127a0f](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L110))

16. Vitest execution metadata MUST retain each case's actual passed, failed, skipped or pending state. Discovery alone MUST record unknown, even when supplied a passing snapshot; module errors, suite errors and unhandled errors MUST also leave execution unknown. A successful file-level result MUST NOT upgrade these states to passing execution evidence. ([validated by retains the runner's %s result without using the file outcome @3d01c77f](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L71), [validated by records collection as unknown even when the supplied case says passed @cabd5e04](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L83), [validated by records unknown for runner errors %j](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L96))

17. Native declaration locations MUST use positive, integral line and column values; absent or invalid positions MUST remain absent instead of being inferred from a title. Native line ranges MUST preserve distinct declarations with repeated titles and keep parameterized cases at their shared declaration, ending before the next native declaration. A file with a missing native location MUST retain unknown bounds. ([validated by omits invalid or missing location %j instead of guessing from its title](libs/shared/src/domain/spec-trace/trace-descriptors-native.test.ts#L133), [validated by keeps native duplicate titles at lines 4 and 8 instead of rebinding both to line 4 @61f13990](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L53), [validated by keeps both native parameter cases at line 4 bounded before the next declaration at line 8 @d87d28ba](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L65), [validated by leaves native bounds unknown when one case lacks its runner location @74c179d8](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L88))

18. The binary MUST match discovery and execution as complete file snapshots by native identity, preserve skipped and unknown siblings through delta selection and chunking, and retain execution metadata through JSON serialization. Missing, additional, duplicate or inconsistent native cases MUST leave the file unknown; legacy aggregate success and discovery claims MUST NOT create execution proof. ([validated by TestBuildReportKeepsNativePassedFailedSkippedAndPendingCases @650474bc](apps/lore-code-trace/report_execution_test.go#L48), [validated by TestBuildReportDoesNotUpgradeLegacyFileSuccessOrDiscoveryClaims @fb97cf35](apps/lore-code-trace/report_execution_test.go#L74), [validated by TestBuildReportRejectsIncompleteOrAmbiguousNativeSnapshots @7765d8d8](apps/lore-code-trace/report_execution_test.go#L85), [validated by TestNativeExecutionSurvivesReportJSON @c8dedf88](apps/lore-code-trace/report_execution_test.go#L187), [validated by TestSelectDeltaKeepsSkippedAndUnknownSiblingsOfAnAffectedCase @c42d2a56](apps/lore-code-trace/delta_test.go#L79), [validated by TestChunkReportKeepsNativeCaseSnapshotsComplete @8336b441](apps/lore-code-trace/chunk_test.go#L56))

19. Unknown native snapshots MUST advertise their final whole-file union size, including discovery-only and execution-only cases, so an invalid rerun replaces old passing proof with unknown evidence. Contradictory discovery/runtime counts or malformed execution invalidate the snapshot. Complete legacy records without a count remain without one and cannot establish automatic behavioral completion. ([validated by TestBuildReportUnknownNativeCountsMatchTheFinalWholeFileSnapshot @a1c9c917](apps/lore-code-trace/report_execution_test.go#L233), [validated by TestNativeFileCaseCountSurvivesJSONOnCompleteSnapshots @a040b4a6](apps/lore-code-trace/report_execution_test.go#L211))

20. `lore-code-trace affected --base <ref>` prints one JSON value on stdout: the sorted, repo-relative test files to run, or `null`, which means run everything. ([validated by TestRunAffectedPrintsTheFolderRuleSelectionWithoutAnAPI @b646736b](apps/lore-code-trace/affected_test.go#L273), [validated by TestRunAffectedAddsTheGraphRuleSelection @21386044](apps/lore-code-trace/affected_test.go#L284), [validated by TestRunAffectedPrintsNullWhenAChangedPathMatchesRunAllWhen @629f2a6a](apps/lore-code-trace/affected_test.go#L300), [validated by TestRunAffectedPrintsNullForAWholeSuiteEntry @067ce71f](apps/lore-code-trace/affected_test.go#L322))

21. The folder rule selects the tests beside or below the changed file's folder, plus the tests in the folder the manifest's `test_dirs` maps it to (the longest source prefix wins); a changed test selects itself, and a file at the repository root selects nothing. ([validated by TestFolderRuleSelectsTestsBesideAndMappedFromChangedFiles @9dab6c61](apps/lore-code-trace/affected_test.go#L57))

22. The changed line ranges of each file come from the new side of the diff's hunks. ([validated by TestParseChangedRangesReadsNewSideHunksPerFile @ddd63e46](apps/lore-code-trace/affected_test.go#L24))

23. The graph rule asks `POST /api/repos/:o/:r/trace/tests-covering` which tests cover the changed non-test files, 500 changes per call. ([validated by TestFetchCoveringTestsPostsTheChangesAndReturnsTheTests @abe584f9](apps/lore-code-trace/affected_test.go#L156), [validated by TestFetchCoveringTestsSplitsMoreThan500ChangesIntoChunks @4e680c4e](apps/lore-code-trace/affected_test.go#L190))

24. A failed graph lookup is only logged and the folder rule still answers; without `LORE_API_URL` the graph rule is skipped. ([validated by TestFetchCoveringTestsReturnsAnErrorOnAServerError @7066d763](apps/lore-code-trace/affected_test.go#L223), [validated by TestRunAffectedPrintsTheFolderRuleSelectionWithoutAnAPI @b646736b](apps/lore-code-trace/affected_test.go#L273))

25. `affected` keeps only the files the manifest's `list` command reports. ([validated by TestRunAffectedAddsTheGraphRuleSelection @21386044](apps/lore-code-trace/affected_test.go#L284))

26. `affected` prints `null` when a changed path matches a `run_all_when` glob, when the `list` command fails, or when an entry runs the whole suite. ([validated by TestRunAllHitMatchesAChangedPathAgainstTheGlobs @31ba601f](apps/lore-code-trace/affected_test.go#L135), [validated by TestRunAffectedPrintsNullWhenAChangedPathMatchesRunAllWhen @629f2a6a](apps/lore-code-trace/affected_test.go#L300), [validated by TestLoreManifestRunsEverythingWhenTheTestSetupChanges @b90ee095](apps/lore-code-trace/manifest_acceptance_test.go#L95), [validated by TestRunAffectedPrintsNullWhenListFails @667933cf](apps/lore-code-trace/affected_test.go#L311), [validated by TestRunAffectedPrintsNullForAWholeSuiteEntry @067ce71f](apps/lore-code-trace/affected_test.go#L322))

27. A manifest entry accepts the optional `run_all_when` (globs) and `test_dirs` (source prefix to test prefix), in the Go binary and in the TypeScript loader. ([validated by TestParseManifestReadsRunAllWhenAndTestDirs @0d6726d1](apps/lore-code-trace/manifest_test.go#L87), [validated by keeps run_all_when globs and test_dirs mappings on a manifest entry @4f5f9c0e](libs/shared/src/domain/test-command-manifest.test.ts#L119))

28. A manifest entry may declare `list_files`, a command that prints only its test files as a JSON array of paths; `lore-code-trace affected` lists the entry's tests with it instead of `list`, so a repository whose `list` is slow need not run it; paths are repo-relative after `path_prefix_strip`, a failing or non-JSON `list_files` answers `null`, a non-string one is dropped, and an entry with `list_files` but no `list` is listable rather than run whole. ([validated by TestParseManifestReadsListFiles @aa3eb921](apps/lore-code-trace/manifest_test.go#L106), [validated by TestRunAffectedListsTestFilesWithListFilesInsteadOfList @5dabca1a](apps/lore-code-trace/affected_test.go#L333), [validated by keeps a list_files command on a manifest entry @8b605792](libs/shared/src/domain/test-command-manifest.test.ts#L133), [validated by TestRunAffectedNarrowsAWholeSuiteEntryThatDeclaresListFiles @959ef47b](apps/lore-code-trace/affected_test.go#L345), [validated by TestRunAffectedPrintsNullWhenListFilesOutputIsNotAJSONArray @d070e145](apps/lore-code-trace/affected_test.go#L357), [validated by TestRunAffectedPrintsNullWhenListFilesFails @5a91a452](apps/lore-code-trace/affected_test.go#L366), [validated by TestRunAffectedStripsPathPrefixFromListFilesPaths @5da68669](apps/lore-code-trace/affected_test.go#L375), [validated by drops a list_files that is not a string @7ddad3b5](libs/shared/src/domain/test-command-manifest.test.ts#L142))

28a. Lore's own `list_files`, `libs/shared/scripts/trace/list-files.mjs`, names from git the test files under the `src` folder of every traced package, with plain node and no install. ([validated by list-files names the traced packages' test files and nothing outside their src @97fe5371](scripts/list-files.test.mjs#L12))

29. `lore-code-trace --affected --base <ref>` runs only the test files `affected` selects, through the manifest's own `run` or `run_many`, and posts nothing: an empty selection runs no test and succeeds, a `null` selection runs every test, and a selected test file that fails, or crashes or times out without a result, makes the command fail. ([validated by TestAffectedRunRunsOnlyTheSelectedTestFiles @b1aa2a34](apps/lore-code-trace/affected_run_test.go#L62), [validated by TestAffectedRunRunsNothingWhenNoTestIsAffected @43fbf84c](apps/lore-code-trace/affected_run_test.go#L78), [validated by TestAffectedRunFailsWhenASelectedTestFails @9da0f3ab](apps/lore-code-trace/affected_run_test.go#L93), [validated by TestAffectedRunFailsWhenASelectedTestFileCrashes @95d385a0](apps/lore-code-trace/affected_run_test.go#L105))

29a. The onboarding instruction for `lore-tests.yml` keeps the ingest job on pushes to the default branch only, gated with `if: github.event_name != 'pull_request'` because triggers apply to the whole workflow, and adds a job for draft pull requests only (triggered on `opened, synchronize, reopened`) that runs `lore-code-trace --affected --base origin/<base>` without `--post` and fails on a failing test, but warns and skips, rather than failing, when `LORE_INGEST_URL` is unset or the download still fails *(amended 2026-12-18)*; it tells the onboarding agent to add `run_all_when`, `test_dirs` and `list_files` to the manifest when absent, and leaves the repository's own CI workflows unchanged. ([validated by keeps the ingest job on push to the default branch only, never on pull_request @5ae81fde](libs/shared/src/lib/lore-tests-instruction.test.ts#L17), [validated by adds a pull_request trigger with opened, synchronize and reopened, without ready_for_review @0fac8f37](libs/shared/src/lib/lore-tests-instruction.test.ts#L23), [validated by describes a draft-only job gated on github.event.pull_request.draft == true @f0d23da7](libs/shared/src/lib/lore-tests-instruction.test.ts#L28), [validated by runs lore-code-trace --affected against the base branch without --post and without soft-fail @4d6e0115](libs/shared/src/lib/lore-tests-instruction.test.ts#L34), [validated by tells the agent to add run_all_when, test_dirs and list_files to .lore/test-commands.yml when absent @cec125ad](libs/shared/src/lib/lore-tests-instruction.test.ts#L43), [validated by states the repo's own CI workflows are not changed @1c63d016](libs/shared/src/lib/lore-tests-instruction.test.ts#L49), [validated by gates the ingest job with if: github.event_name != 'pull_request' @5994fcda](libs/shared/src/lib/lore-tests-instruction.test.ts#L126), [validated by has the draft job warn and skip when the Lore URL is unset or the download fails, failing only on a failed test @c6948277](libs/shared/src/lib/lore-tests-instruction.test.ts#L91))

## Limitations & Open Questions

1. **Per-test attribution is tooling-dependent.** LCOV `TN:` (Vitest/Jest, pytest-cov) gives per-test coverage + pass/fail; Go `-coverprofile` is per-file aggregate (`test_name='*'`, no per-test `passed`). Aggregate rows still beat name-overlap; documented in the report response counts.
2. **Flaky tests.** A flaky red could raise a false `spec-violated`. Mitigation: the flaky guard (N consecutive failures or a re-run confirm). **Open question:** the exact N / re-run policy and whether it's per-repo configurable.
3. **Monorepo path mapping.** Coverage paths must be normalized repo-relative to join `CodeChunk.file_path`; the manifest's `cwd`/`path_prefix_strip` and the CI template own normalization.
4. **Trust on CI-posted results.** A misconfigured or malicious CI could post garbage. Mitigation: write-scope token + the report counts as a smell test; signing/rate-limiting is a follow-up.
5. **Cluster sandbox.** A confined cluster sandbox for opt-in execution (so a non-pod agent could run commands) is deferred; today execution is local / CI / claude-runner pod only.
6. **`tests.list` cost.** Some runners must compile/collect to list. The list result is cached per `commit`; re-list only on a changed test set.
