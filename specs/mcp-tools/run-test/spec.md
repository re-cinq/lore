# Feature Specification: lore_run_test MCP Tool

| Field   | Value                                       |
|---------|---------------------------------------------|
| Feature | lore_run_test MCP Tool                           |
| Status  | In Progress                                 |
| Created | 2026-06-10                                  |
| Owner   | Platform Engineering                        |
| Tool    | `lore_run_test`                                  |
| Module  | Spec-Trace (`spec-trace/run-test.local.ts`)          |
| Scope   | local                                       |

`lore_run_test` runs a single test by its runner-native id through the repo's declared run command in the caller's trusted sandbox and returns the pass/fail outcome plus the covered code ranges.

## Problem Statement

To attach per-test coverage to the spec-traceability graph, the system needs to
run one test and learn which code chunks it exercises. `lore_run_test` runs a single
test by its runner-native id through the repo's declared `run` command (from
`.lore/test-commands.yml`) in the caller's local sandbox and returns the
pass/fail outcome plus the covered code ranges. As with `lore_list_tests`, the
arbitrary `run` command may execute only in a trusted sandbox, never on the
shared GKE server.

## Interface

Registered via `server.tool` ([registration](apps/mcp-server/src/transport/tools/spec-trace/run-test.local.ts)).

- **name**: `lore_run_test`
- **description** (verbatim):

```text
Runs a single test by selector using the repo's .lore/test-commands.yml 'run' command; returns {passed: boolean, covered: [{file, startLine, endLine}]}. Use to execute ONE test and see what code it covers. Instead: to discover selectors first use lore_list_tests; to read built-graph coverage without executing use lore-query-trace.
Trusted-sandbox only — executes a shell command in your local checkout. The shared cluster server refuses and returns "Test commands run only in a trusted sandbox — run in CI or locally."
```

### Input schema (Zod)

| Param | Type | Required | Default | Constraint / notes |
|-------|------|----------|---------|--------------------|
| `selector` | string | yes | — | Runner-native test id from lore_list_tests output; substituted into the manifest's run command at the {selector} placeholder. Format is runner-specific, e.g. 'tests/test_api.py::TestAuth::test_login' (pytest) or 'src/auth.test.ts > logs in' (vitest). |

## Behavior

1. Resolve the repo root: `getRepoRoot()` or fall back to `process.cwd()`.
2. Load the manifest with `loadTestCommandManifests(root)` ([loader@506b4501](../../../apps/mcp-server/src/work/spec-trace/spec-trace-tools.ts#L190)) — resolves `lore.repos.settings.test_commands` ahead of `<root>/.lore/test-commands.yml` (a failed, refused or non-JSON settings answer falls back to the file), keeps every polyglot entry, and returns `null` when neither declares a manifest. ([validated by `prefers lore.repos.settings.test_commands over .lore/test-commands.yml in lore_list_tests and lore_run_test` @2e5ff523](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L39), [validated by `never runs test_commands carried in a refused (401) settings answer, and falls back to .lore/test-commands.yml` @36ae6c26](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L133), [validated by `falls back to .lore/test-commands.yml when the settings answer is 200 but not JSON` @4b20912c](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L202), [validated by `selects and executes the matching polyglot manifest entry in its per-entry cwd` @8001d28a](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L277), [validated by `falls back to .lore/test-commands.yml when the settings request fails, and returns null when neither declares a manifest` @fb109954](apps/mcp-server/src/transport/tools/spec-trace/test-commands.acceptance.test.ts#L334))
3. Delegate to `runTestTool(process.env, manifest, selector, root)`
   ([handler@bc00f764](../../../apps/mcp-server/src/work/spec-trace/spec-trace-tools.ts#L105)):
   1. **Trust-boundary gate** — `executionRefusal(env)`
      ([gate@1dc76dec](../../../libs/shared/src/outbound/project/lib/trust.ts#L12)) returns a non-null
      string when `LORE_DB_HOST` is set. When non-null, return it immediately
      **without running the run command**.
   2. **Manifest precondition** — when `manifest` is `null`, return
      `"No test-command manifest declared for this repo."`.
   3. Run via `runTestsRun(manifest.run, selector, resolveCwd(...))`: substitute
      `{selector}` into the command, execute under a timeout (runaway → kill +
      reject), and parse stdout into a `RunResult` `{passed, covered:[{file,
      startLine, endLine}]}` (rejects naming the run command if not JSON).
   4. Strip `manifest.path_prefix_strip` from each covered chunk's `file` and
      `JSON.stringify` the result.
4. Any thrown error is caught by the registration wrapper and returned as
   `"Error: {message}"`.

## Output

A single MCP text content block. One of, in priority order: the trust-boundary
refusal `"Test commands run only in a trusted sandbox — run in CI or locally."`,
the `"No test-command manifest declared for this repo."` text, a JSON
`{passed:boolean, covered:[{file,startLine,endLine}]}` object, or `"Error: …"`.
**Never throws**.

## Dependencies & side effects

- `getRepoRoot()`, `loadTestCommandManifest`.
- `executionRefusal(env)` keyed on `LORE_DB_HOST`.
- `runTestsRun` spawns the manifest's `run` command (with `{selector}`
  substituted) through a shell — **arbitrary command execution**, timeout-bounded.
- No DB, no network, no writes.

## Acceptance Criteria

The tool returns the CI-or-local refusal without running the run command when
`LORE_DB_HOST` is set. ([validated by `returns the CI-or-local refusal without running the run command on the cluster` @9d7442ef](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L111), [validated by returns passed true and the covered range the manifest's run command prints for selector a.test.ts @a6db5c07](apps/mcp-server/src/transport/tools/spec-trace/run-test.local.test.ts#L15), [validated by refuses on the shared server, where LORE_DB_HOST is set @27e90649](apps/mcp-server/src/transport/tools/spec-trace/run-test.local.test.ts#L29))

The null-manifest precondition shares its branch with `listTestsTool` and is
covered there — no dedicated null-manifest case exists for the run path, but the
identical guard on the list path is validated.
([validated by `reports no manifest declared when the manifest is null on a local sandbox` @87901990](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L82))

`runTestsRun` substitutes the selector into the run command before executing.
([validated by `substitutes the selector into the run command before executing` @f0d1938a](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L163))

`runTestsRun` rejects when the command outlives the timeout.
([validated by `rejects when the run command outlives the timeout` @31c51b4b](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L176))

`runTestsRun` rejects naming the run command when output is not JSON.
([validated by `rejects naming the run command when output is not JSON` @253fd046](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L187), [validated by reports the error when the run command prints no JSON @cf7fb0e8](apps/mcp-server/src/transport/tools/spec-trace/run-test.local.test.ts#L40))

`path_prefix_strip` is removed from covered-chunk file paths.
([validated by `removes a matching leading prefix` @353e6509](apps/mcp-server/src/work/spec-trace/spec-trace-tools.test.ts#L195))

The registration wrapper's `getRepoRoot()` cwd-resolution and `Error: …` framing
are exercised only end-to-end through the live MCP server. *(untested: the thin
registration closure has no unit seam; the `runTestTool` orchestration it calls
is covered above.)*

## Out of Scope

- The `list` command path — owned by [`lore_list_tests`](../list-tests/spec.md).
- Full-suite report assembly (`buildTestReport`) and report chunking — used by the
  `trace:run-tests` CLI, not this tool.
- Graph persistence of coverage edges (Dgraph projection — deferred seam).
