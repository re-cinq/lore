# Feature Specification: Testing Standards

| Field    | Value                          |
|----------|--------------------------------|
| Feature  | Testing Standards              |
| Branch   | improve-web-ui                 |
| Status   | In Progress                    |
| Created  | 2026-05-29                     |
| Owner    | Platform Engineering           |
| Target   | Ongoing convention             |

Testing Standards codifies Lore's test methodology and conventions — TDD by default, vitest as the single runner, an attributable per-subproject CI job, fast dependency-free unit suites, and behaviour-over-implementation tests — as a first-class, ingestible spec rather than scattered CLAUDE.md bullets.

## Problem Statement

Lore has 44 test files across four subprojects (`shared`, `mcp-server`,
`agent`, `web-ui`) and vitest is already the de-facto runner everywhere — but
the standard was never written down. As a result:

- New code ships test-after (or untested): the `improve-web-ui` branch added a
  PR-status classifier, README markdown helpers, and spec-path validation with
  no tests.
- No single workflow runs the unit suites; only `test-integration.yml`
  (Postgres-backed, mcp-server only) exists, so unit regressions are not gated.
- Conventions live as scattered bullet points in `CLAUDE.md` rather than as a
  first-class, ingestible spec.

This spec codifies the methodology and conventions so they are discoverable by
both humans and the Lore agent. The decision record is `ADR-018`.

## Requirements

1. **Test-first by default** — new behaviour is developed via the TDD
   Red-Green-Refactor cycle.
2. **One runner** — vitest, `globals: true`, node environment.
3. **Attributable CI** — each subproject's suite runs as its own CI job.
4. **Fast unit feedback** — unit suites carry no external dependencies;
   anything needing Postgres is an integration test, isolated.
5. **Behaviour over implementation** — tests describe what code does, survive
   refactors, and read as natural language.

## Methodology — TDD (mandatory for new code)

Per the `tdd-start` skill. The **Three Laws**:

1. Do not write production code unless it is to make a failing test pass.
2. Do not write more of a test than is sufficient to fail (compile errors count).
3. Do not write more production code than is sufficient to pass the current test.

The **Red → Green → Refactor** cycle:

- **Red** — write one failing test; run it; confirm it fails for the expected
  reason. No production code yet.
- **Green** — write the simplest code that passes (hardcoding is fine here);
  confirm the whole suite is green.
- **Refactor** — remove duplication and improve clarity in both production and
  test code without changing behaviour; suite stays green throughout.

Working rules: one test at a time; **commit on green** before refactoring;
**triangulate** (add a second case to force a general solution when the simplest
implementation would hardcode); keep suites sub-second; delete dead tests.

**Exception — characterization / test-after** is allowed only when adding tests
to pre-existing code (e.g. the `improve-web-ui` backfill). Such tests still
follow every convention below.

## Standards

### Naming

Use one of two forms (no `should`):

- Behavioural: `given [context], when [action], then [expected outcome]`
- Unit: `[function] returns [expected] when [input/condition]`

The unit form must read naturally with the `it(...)` call —
`it("returns true when positive number")`. Name tests by the tested data and
the expected outcome, not by implementation detail.

#### Spec-sentence acceptance links (opt-in)

A test that validates a **spec success-criterion / acceptance statement** may
opt into a third form so the spec-traceability runner links it to that statement
automatically — no inline `([validated by])` edit, no anchors. Nest three levels:

```ts
describe("<spec H1 title>", => {          // matched as a substring of Spec.title
  describe("<verbatim success-criterion sentence>", => {  // matched against the statement text
    it("<label>", => { /* asserts */ });
  });
});
```

The link is derived **structurally** from the describe chain (`suite[0]` = spec,
`suite[1]` = sentence), so it never collides with a separator and a plain
two-level unit test (`describe(unit) > it(behavior)`) can never accidentally
link. Rules: use it **only** for acceptance tests — never on pure unit tests;
copy the sentence **verbatim** from the spec (whitespace, casing, and inline
links are normalized away, so a ragged multi-line copy is fine, but the words
must match); the `<label>` still follows the unit/behavioural naming above.

### Assertions

- Prefer `toEqual({...})` / `toMatchObject({...})` over many single-field asserts.
- No redundant `toBeDefined()` before `toMatch()` / `toMatchObject()`.
- Combine exception checks into a single `expect(...).rejects.toThrow(...)`.
- Use optional chaining in assertions: `expect(obj.data?.field)`.

### Placement

- `agent`, `mcp-server`: tests in `src/__tests__/`.
- `shared`, `web-ui`: tests co-located as `*.test.ts` next to the source.

### Structure

- Extract pure functions (no side effects, no JSX) so logic is testable without
  importing IO or component modules. The branch's `validateSpecPath` and
  `readme-markdown` helpers are the pattern.
- Use `vi.fn()` for mocks; for filesystem work use a tmpdir created in
  `beforeEach` and removed in `afterEach`.
- Remove duplicated test structure with `test.each`, `beforeEach`, or helpers.

### What to test

Pure logic — validators, parsers, classifiers, decision functions. Do not write
tests that only exercise a thin wrapper around an external API or the database.

### Speed

No test takes more than 10 seconds, and a unit test gets vitest's 5. A test in
the stations, lore-api or mcp-server unit suite gives itself no timeout of its
own, as the last argument or the `timeout` option of an `it`, a `describe` or a
hook, and no test anywhere gives itself more than 10 seconds: a test that needs
more is sitting in a real wait, and the wait is what gets removed. A suite that
does real work (lore-api's integration suite, the SDK studio check, lore-shared
against a live Dgraph) sets 10 seconds once in its vitest config. A test of a
give-up shortens the wait it is given, as the migration tests run a migration's
`lock_timeout` at 200 ms. One test keeps 30 seconds, named in
`eslint.config.mjs`: writing a 3 MB draft of 100,000 paragraphs into a live
plan is 9 seconds of real work.

The GitHub client waits by itself: a second between two writes, and 1, 4 and 9
seconds between the retries of a failed read. Production owes GitHub those
waits; a test against a fake GitHub only sits them out, and one enrol test that
made 24 writes took 25 seconds. Every vitest run sets
`LORE_GITHUB_CLIENT_WAITS=off` (`tools/vitest/github-client-waits.ts`), which
`octokitOptions` reads, so every client is built from `octokitOptions(env)`.

- With `LORE_GITHUB_CLIENT_WAITS=off` a client sends its writes with no wait between them. ([validated by sends 7 writes inside one test's 5 seconds when LORE_GITHUB_CLIENT_WAITS is off @d9376478](libs/shared/src/outbound/project/lib/platform-github-auth.test.ts#L34))
- With `LORE_GITHUB_CLIENT_WAITS=off` a read that keeps failing is still asked 4 times, with no wait between the tries. ([validated by asks GitHub 4 times for a read that keeps failing, inside one test's 5 seconds, when LORE_GITHUB_CLIENT_WAITS is off @402e61bc](libs/shared/src/outbound/project/lib/platform-github-auth.test.ts#L57))
- Unset or `on`, the client keeps its own waits. ([validated by keeps the client's own waits when LORE_GITHUB_CLIENT_WAITS is on @6edc0827](libs/shared/src/outbound/project/lib/platform-github-auth.test.ts#L79))
- Any other value is refused when a client is built. ([validated by refuses LORE_GITHUB_CLIENT_WAITS=%j @619985f6](libs/shared/src/outbound/project/lib/platform-github-auth.test.ts#L85))

### Integration tests

DB-backed tests live under `mcp-server/src/__tests__/integration/`, run via
`vitest.integration.config.ts`, and are excluded from the default `vitest run`.
They execute in `test-integration.yml` with a Postgres service, never in the
unit matrix.

A test never writes to a developer's own database. Suites that write to Postgres
`DELETE` and `TRUNCATE` what they wrote, and a laptop running Lore has its real
database on `localhost:5432`, so such a suite takes its connection from
`testDatabase()` in `libs/shared/src/lib/test-database.ts` and never reads
`PG*` with defaults of its own. Underneath, `tools/vitest/test-database-guard.ts`
refuses every pg connection a test opens without the opt-in. CI opts in on the
Postgres services of `test-integration.yml` and `lore-tests.yml`.

- Without the opt-in a database-backed suite skips with one line naming
  `LORE_TEST_DATABASE=1`, and its own probe never runs, so nothing connects. ([validated by skips with the opt-in reason when the environment names no test database @acee2a7d](libs/shared/src/lib/test-database.test.ts#L12), [validated by skips for PGDATABASE=lore without LORE_TEST_DATABASE=1 @d203e0d3](libs/shared/src/lib/test-database.test.ts#L19), [validated by skips for LORE_TEST_DATABASE=true, which is not the opt-in value 1 @c93aa847](libs/shared/src/lib/test-database.test.ts#L25), [validated by answers the opt-in reason without running the probe when the environment did not opt in @a90ea253](libs/shared/src/lib/test-database.test.ts#L72))
- With `LORE_TEST_DATABASE=1` the suite connects where `PGHOST`, `PGPORT`,
  `PGDATABASE`, `PGUSER` and `PGPASSWORD` say, `localhost:5432` database `lore`
  when they say nothing, and its probe decides whether the schema is there. ([validated by returns the PG* config when LORE_TEST_DATABASE=1 @a7d5b87b](libs/shared/src/lib/test-database.test.ts#L31), [validated by returns localhost:5432 database lore when LORE_TEST_DATABASE=1 names nothing else @6cb95116](libs/shared/src/lib/test-database.test.ts#L53), [validated by answers the probe's own finding when LORE_TEST_DATABASE=1 @6dcf98d7](libs/shared/src/lib/test-database.test.ts#L81))
- A `PGDATABASE` ending in `_test` opts in on its own. ([validated by opts in for PGDATABASE=lore_test without LORE_TEST_DATABASE @5adab54f](libs/shared/src/lib/test-database.test.ts#L63))
- A suite whose own probe finds no usable database names the reason in a test
  of its own, and that test fails with the reason when
  `LORE_REQUIRE_PG_CONTRACT=1`, before any connection when the opt-in is
  missing. ([validated by test-paths.acceptance.test.ts:26 @2181b834](libs/shared/src/domain/test-paths.acceptance.test.ts#L26), [validated by postgres-memory-store.test.ts:32 @2181b834](libs/shared/src/outbound/postgres-memory-store.test.ts#L32), [validated by project.integration.test.ts:33 @2181b834](libs/shared/src/outbound/project/lib/project.integration.test.ts#L33))
- lore-api's integration suite (`vitest.integration.config.ts`, the
  `LORE_DB_*` files under `apps/lore-api/src/integration-tests/`) stops in its global setup,
  before any file opens a pool, unless `LORE_TEST_DATABASE=1` or a
  `LORE_DB_NAME` ending in `_test` opts in. ([validated by refuses LORE_DB_NAME=lore without LORE_TEST_DATABASE=1, naming the opt-in @4c945fbc](libs/shared/src/lib/test-database.test.ts#L92), [validated by accepts LORE_TEST_DATABASE=1 and a LORE_DB_NAME ending in _test @4b3c9075](libs/shared/src/lib/test-database.test.ts#L102), [validated by stops the run when LORE_DB_NAME=lore and LORE_TEST_DATABASE is unset @cc820cef](apps/lore-api/src/integration-test-database.test.ts#L9), [validated by lets the run start when LORE_TEST_DATABASE=1 @b74be0d4](apps/lore-api/src/integration-test-database.test.ts#L16))
- Under every workspace's `vitest` run (shared, assembly-lines, server-core,
  stations, lore-api, mcp-server) a pg client opens no connection unless
  `LORE_TEST_DATABASE=1` or the client names a database ending in `_test`: its
  `connect` fails at once with an error naming the host, port, database and
  the opt-in, through the callback `pg.Pool` passes or as a rejected promise,
  so a test that builds its own pool with pg's `localhost:5432` default or a
  hard-coded host never reaches a developer's database. A `_test` name in `PGDATABASE` does not open a client configured for another database. ([validated by rejects a promise-style connect to database lore without opening it when the environment did not opt in @9e065a84](libs/shared/src/lib/test-database.test.ts#L131), [validated by hands the refusal to a connect callback, as pg.Pool passes one @8330c010](libs/shared/src/lib/test-database.test.ts#L142), [validated by opens the connection when LORE_TEST_DATABASE=1 or the client names a _test database @6f511ac2](libs/shared/src/lib/test-database.test.ts#L153), [validated by refuses a real pg client in this workspace that names database lore without the opt-in @a9f5337f](libs/shared/src/lib/test-database.test.ts#L198), [validated by refuses a client configured for database lore even when PGDATABASE names a _test database @bb6e36a4](libs/shared/src/lib/test-database.test.ts#L168))
- The guard wraps pg's client once, however many test files load the setup. ([validated by wraps a client class once when the setup file runs for every test file @021b0729](libs/shared/src/lib/test-database.test.ts#L180))

## CI Contract

A per-subproject matrix (`.github/workflows/test.yml`, `fail-fast: false`) runs
one job per subproject on every PR to `main`:

| Subproject | Install            | Pre-step                              | Test                          |
|------------|--------------------|---------------------------------------|-------------------------------|
| shared     | `npm install`      | —                                     | `npm test -w @re-cinq/lore-shared` |
| mcp-server | `npm install`      | `npm run build -w @re-cinq/lore-shared` | `npm test -w @re-cinq/lore-mcp` |
| agent      | `npm install`      | `npm run build -w @re-cinq/lore-shared` | `npm test -w @re-cinq/lore-floor` |
| web-ui     | `npm install --prefix web-ui` | —                          | `npm test --prefix web-ui`    |

`mcp-server` and `agent` import the compiled `@re-cinq/lore-shared`, so shared is
built first. `web-ui` is not an npm workspace and is installed in place.

## File Changes

- `.github/workflows/test.yml` — the unit-test matrix (new).
- `agent/vitest.config.ts`, `mcp-server/vitest.config.ts` — exclude `dist/**`
  so stale compiled `dist/__tests__` copies are not discovered.
- `web-ui/src/lib/github.test.ts`, `web-ui/src/lib/spec-path.{ts,test.ts}`,
  `web-ui/src/app/repos/[owner]/[repo]/readme-markdown.{ts,test.ts}` — backfill.

## Out of Scope

- Coverage thresholds / coverage gating.
- E2E / browser tests for web-ui.
- Lint and type-check workflows (separate effort).
- Mutation testing.

## Acceptance Criteria

1. New behaviour is added test-first (Red-Green-Refactor); reviewers can see the
   test in the same or a preceding commit.
2. `npm test` is green for all four subprojects on a clean checkout.
3. A PR to `main` shows four independent `test.yml` runs.
4. Test names follow one of the two approved forms; no `should`.
5. DB-dependent tests do not appear in the unit matrix.
