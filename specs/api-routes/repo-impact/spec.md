# Feature Specification: POST /api/repos/:owner/:repo/impact

| Field      | Value                                                  |
|------------|--------------------------------------------------------|
| Feature    | Repo pre-merge spec-impact query route                 |
| Status     | In Progress                                            |
| Created    | 2026-06-10                                             |
| Owner      | Platform Engineering                                   |
| Route      | `POST /api/repos/:owner/:repo/impact`                  |
| Auth scope | `write` (SCOPE_OVERRIDES)                              |
| Module     | `mcp-server/src/api/routes/impact.ts`                  |

POST /api/repos/:owner/:repo/impact is a deterministic pre-merge read of the spec-traceability store that reports which spec statements a PR diff couples to, plus Checks-API annotations and a markdown comment, failing soft to a neutral result when no store can be read.

## Problem Statement

Before a PR merges, an advisory GitHub Action needs to know which spec
statements the diff couples to and which it orphans (deletes the only coverage
for). This must be a deterministic, zero-LLM graph read that **never** red-Xes
the PR: when the spec-traceability graph is unreachable the route degrades to a
neutral "unavailable" result, not an error. The route walks the graph for the
diff's changed ranges and returns the `ImpactReport` plus pre-shaped Checks-API
`annotations[]` and a markdown `comment` the Action renders verbatim.

## Interface

- **Method + path**: `POST /api/repos/:owner/:repo/impact`
  (regex `^/api/repos/[^/]+/[^/]+/impact(\?|$)`).
  Implemented by the [route registration](../../../apps/lore-api/src/app/build-server.ts)
  dispatching to the [`handleImpactRoute` handler @c26f2be2](../../../apps/lore-api/src/transport/routes/impact/impact.ts#L73).
- **Auth scope**: `write`. Matched by `SCOPE_OVERRIDES`
  (`/api/repos/[^/]+/[^/]+/impact(\?|$|/)` → `write`). The write scope reflects
  the privileged ingest surface, **not** test execution — a graph read is not
  gated by the trust boundary that forbids running tests on the shared server.
- **Rate bucket**: `default` (200/min).

### Request body (`ImpactBody`)

| Field         | Type             | Required | Notes |
|---------------|------------------|----------|-------|
| `protocol`    | number           | no       | Wire format. Absent → treated as 1 and the findings are suppressed. |
| `commit`      | string           | no       | Diff head (informational). |
| `base`        | string           | no       | Merge base the diff was taken from. |
| `graphCommit` | string \| null   | no       | Baseline the client aligned against, from `GET …/impact/base`. When sent and not the store's current baseline, no file counts as aligned *(amended 2026-11-25)*. |
| `files`       | `ChangedRange[]` | no       | `{ path, ranges, baseRanges?, deleted?, aligned? }`. Non-array → `[]`. |
| `docs`        | `ChangedDoc[]`   | no       | `{ path, content }` head text of changed spec/ADR files. Non-array → `[]`. |

The three range arrays are not interchangeable, and conflating them is what made
this route's answers untrustworthy:

- **`baseRanges` → graph lookup.** Old side of every hunk, in the diff base's
  numbering, which is the numbering the graph's ranges are expressed in. Includes
  pure insertions (`@@ -100,0 +101,5 @@`) as a straddling interval.
- **`ranges` → annotation anchoring only.** Head-side, because that is what the
  GitHub Checks API needs.
- **`deleted` → orphan detection.** Old-side deletions.

`aligned` records whether the file is byte-identical at `graphCommit` and at
`base`. Only then is `baseRanges` exactly graph coordinates. A tree the
workflow could not read (`git ls-tree` failed) proves nothing, so then no
file is aligned. *(added 2026-12-18, workflow version 4)* ([validated by marks src/a.ts aligned when its blob is the same at the graph baseline and the merge base @3a09917a](libs/shared/src/work/trace-impact-workflow.test.ts#L172), [validated by marks src/a.ts not aligned when git ls-tree fails at both revisions @78b4441f](libs/shared/src/work/trace-impact-workflow.test.ts#L178))

### Response

`200 application/json`: `{ ...ImpactReport, annotations, comment }` where
`ImpactReport` is
`{ status, protocol?, coordinates?, skipped?, statements, orphaned, testSelectors, graphCommit?, graphCommitAt?, examined? }`.

`examined` carries `{ files, withGraphData, docs, newStatements, changedWithoutTests }` —
the numbers behind an honest negative.

`400 application/json` `{ error: "could not resolve repo from url" }` if the
URL does not yield `owner/repo`.

### `GET /api/repos/:owner/:repo/impact/base`

Serves the commit whose line numbering the repo's graph ranges are expressed in,
so the client can decide per file whether its diff is comparable. Scope `read`.
Returns `200 { graphCommit, graphCommitAt, source }`, with
`{ graphCommit: null, source: "none" }` both for a repo that has never been
stamped and for a failed read — a missing baseline degrades the check, it does
not fail it. *(amended 2026-11-25)* The baseline is the commit the store that
answers the coverage reads recorded once that coverage was written: Dgraph's
`Repo.trace_commit` under `lore` and `both` (`source: "repo-stamp"`), and under
`utopia` the commit the coverage mirror records under the `utopia-coverage` kind
of `pipeline.ingest_state` once every part of a report that covered lines was
pushed with no failed item (`source: "utopia-mirror"`), and none while a report
is being mirrored or after a failed push. The `test-report` pointer is not used:
it moves when a report is ingested even if the mirror push failed or the report
covered nothing. A backend whose answering store cannot be read answers
`{ graphCommit: null, source: "none" }`. Implemented by [`impactBaseRoute@21ef64c2`](../../../apps/lore-api/src/transport/routes/impact/impact-base.ts#L23).

## Behavior

1. Dispatcher gates: rate-limit (`default`), then bearer auth —
   `getRequiredScope(url)` returns `write`. Missing token → 401; insufficient
   scope → 403.
2. `repoFromReposUrl(req.url)` resolves `owner/name`; on no match, write
   `400 { error: "could not resolve repo from url" }` and return.
3. `readJsonBody(req)` parses the body; `files = Array.isArray(body.files) ? body.files : []`.
4. **`safeComputeImpact`** — the fail-soft core *(amended 2026-11-25,
   re-cinq/lore#5071: it held a Dgraph client and walked the graph)*:
   1. `answeringTrace("lore-api", pool)` — the trace port `LORE_TRACE_BACKEND`
      selects (`lore`, `utopia` or `both`), or none when the store whose answers
      that port returns cannot be read: Dgraph (`LORE_DGRAPH_HTTP`) under `lore`
      and under `both`, where Dgraph answers, and the Utopia reader
      (`UTOPIA_API_URL` and `UTOPIA_TOKEN`) under `utopia`. With none the route
      returns the module constant
      `UNAVAILABLE = { status:"unavailable", statements:[], orphaned:[], testSelectors:[] }`.
      This is the **expected** fail-soft and logs nothing.
   2. A client that did not declare `protocol: 2` computed its diff against the
      base-branch tip rather than the merge base, so its file list carries
      everything merged to the base since the branch point. Its findings are
      suppressed — `{ status:"ok", protocol:1, statements:[], skipped:[{ path:"*",
      reason:"legacy-client" }] }` — and the comment explains why instead of
      publishing them.
   3. Otherwise the baseline is the port's `coverageBaseline` (a failed read is
      no baseline) and `computeImpact(trace, repo, files, { docs, protocol, baseline })`
      couples the diff through four routes, each with its own evidence tier.
      The coupled statements are read once, keyed by the store's own statement
      id, and each finding lists the tests its links name plus every test file
      the store links it to from the test side:
      - an implementation link in a statement naming a changed file (`file-link`),
        read from the port's coupled statements,
      - a test file whose run covered a changed line → the statements it
        validates (`coverage`), read with `testsCovering`; *(amended
        2026-11-26)* `file-coverage` instead when that test file also
        validates other statements, since the store keeps coverage per test
        file and cannot say whose test ran the line,
      - a validated-by link naming a changed test file (`test-link`), which is
        how a changed test couples to what it was holding up,
      - changed spec → its statements' text hashes against the same spec's
        markdown on the default branch, read with `source` (`statement-edit`),
        which is how a spec-only PR couples at all.

      Only the coverage route is line-precise; it runs only for files whose
      `aligned` flag and a present baseline make the coordinates comparable,
      and the rest are coordinate-free and always run. Every skipped file is
      recorded in `skipped[]` with its reason (`unaligned` / `no-baseline` /
      `baseline-moved` / `code-moved`). *(amended 2026-11-26)* `code-moved`
      is an aligned file whose code the Utopia mirror pushed since it began
      mirroring the baseline's report, or any code file when that time is not
      recorded (`coverageBaseline().movedFiles`): its stored coverage may count
      lines from other definitions than the report's.
      Whether the diff deletes a statement's only coverage is **not** checked:
      it needs every statement's whole coverage footprint, which the trace port
      does not serve, so `orphaned` is always empty and the comment says
      removed coverage is not checked.
   4. *(added 2026-11-26)* Under `utopia` and `both` the route logs one debug
      line per report, `[impact] <repo> under <backend>: <n> file(s), <n>
      doc(s), <n> statement(s) in <ms>ms`, so the time a report takes can be
      compared between the stores; under `lore` it logs none.
   5. A thrown error (a store that is reachable but errors) is caught, logged
      with context (`[impact] query failed for <repo> (trace store reachable
      but errored): <stack>`), and degraded to `UNAVAILABLE` — never a 500.
5. **Shaping** — `annotations = report.status === "ok" ? buildImpactAnnotations(report, files) : []`
   (empty on `unavailable`); `comment = buildImpactComment(report)` (the
   markdown the Action posts, including the neutral skip text on `unavailable`).
6. Write `200 { ...report, annotations, comment }`.

The handler reads Postgres for the baseline, and for the Utopia mirror's records when the backend is Utopia's; it writes nothing.

## Output

| Condition | Status | Body |
|-----------|--------|------|
| URL has no repo slug | 400 | `{ "error": "could not resolve repo from url" }` |
| No trace store / read error | 200 | `{ status:"unavailable", statements:[], orphaned:[], testSelectors:[], annotations:[], comment }` |
| Store read | 200 | `{ status:"ok", statements:[…], orphaned:[…], testSelectors:[…], annotations:[…], comment }` |
| No bearer token | 401 | `{ "error": "unauthorized" }` (dispatcher) |
| Token lacks `write` | 403 | `{ "error": "insufficient scope" }` (dispatcher) |

## Dependencies & side effects

- Handler `handleImpactRoute`; `safeComputeImpact` wrapper.
- `@re-cinq/lore-shared`: `contextTrace`, `computeImpact`,
  `buildImpactAnnotations`, `buildImpactComment`.
- The trace port `LORE_TRACE_BACKEND` selects: Dgraph via `LORE_DGRAPH_HTTP`,
  the Utopia mirror via `UTOPIA_API_URL`/`UTOPIA_TOKEN`, or both compared.
- Postgres `pipeline.ingest_state` for the baseline.
- Env: `LORE_TRACE_BACKEND`, `LORE_DGRAPH_HTTP`, `UTOPIA_API_URL`, `UTOPIA_TOKEN`; `LORE_INGEST_TOKEN` (legacy auth).
- No DB write, no agent fan-out. Read-only.

## Acceptance Criteria

Under the `lore` backend with Dgraph unconfigured, the route fails soft to `200` with
`status:"unavailable"` and empty statements/orphaned/annotations — never a 500.
([validated by `returns 200 status unavailable with empty annotations when Dgraph is not configured` @f67c99b7](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L67))

A request with an unknown token is rejected with 401. ([validated by `returns 401 when the token is unknown` @dd6a040c](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L235))

Under `utopia`, `GET …/impact/base` answers the commit the coverage mirror recorded under the `utopia-coverage` kind of `pipeline.ingest_state` and when, not the `test-report` pointer, and a failed read of it answers `{ graphCommit: null, source: "none" }`. *(amended 2026-11-25, re-cinq/lore#5071: it answered the `test-report` pointer.)* ([validated by answers the commit the Utopia coverage mirror recorded for o/r, and when, under LORE_TRACE_BACKEND=utopia @6c61ce61](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L75), [validated by reads the utopia-coverage kind of o/r from pipeline.ingest_state, not the test-report pointer @e5445ea6](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L87), [validated by returns a null baseline rather than an error when reading pipeline.ingest_state fails @bf3afe08](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L99))

An unparseable request body is rejected with a native 400 (ADR-034 hapi payload parse). ([validated by `impact-route.test.ts@d41c84e1`](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L259))

The body accepts a `docs[]` array carrying the head text of changed spec/ADR files, forwarded to `computeImpact` as `ImpactOptions.docs` for the statement-identity coupling. Like `files`, it is validated as `unknown` and degrades to `[]` rather than 400ing, so a client sending a shape this server does not understand still gets an advisory answer. ([validated by `impact-route.test.ts@47357f42`](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L245))

`GET …/impact/base` serves the graph baseline and answers `{ graphCommit: null, source: "none" }` rather than erroring when Dgraph is unconfigured and no test report has been ingested, so a missing baseline degrades the check instead of failing it; a request without a token is rejected. ([validated by `impact-base-route@95d36b64`](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L68), [validated by `impact-base-route.test.ts@dd6a040c`](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L127), [validated by returns a null baseline rather than an error when Dgraph is not configured and no database is available @16f00e2c](apps/lore-api/src/transport/routes/impact/impact-base-route.test.ts#L114))

A client that does not declare `protocol: 2` has its findings suppressed and is told why, because a diff taken against the base-branch tip carries every commit merged to the base since the branch point. ([validated by `trace-impact@fc1866a3`](libs/shared/src/work/spec-trace/trace-impact.test.ts#L827), [validated by `trace-impact@7aafc60c`](libs/shared/src/work/spec-trace/trace-impact.test.ts#L840))

Under `LORE_TRACE_BACKEND=utopia` the route reads the spec documents through the Utopia reader and names the statement whose implementation link names a changed file, and it measures the diff against the commit the coverage mirror recorded. A backend whose answering store cannot be read — `utopia` with no Utopia reader configured, `both` with no Dgraph — answers `unavailable` rather than an empty `ok`. ([validated by reads specs/a/spec.md through the Utopia reader under LORE_TRACE_BACKEND=utopia and names its statement for a change to src/a.ts @29807148](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L82), [validated by measures the diff against the commit the Utopia coverage mirror recorded for o/r @af025fd5](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L219), [validated by answers unavailable under LORE_TRACE_BACKEND=utopia when no Utopia reader is configured @10ddc1ee](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L196), [validated by answers unavailable under LORE_TRACE_BACKEND=both when Dgraph, which answers there, is not configured @e80670d6](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L207))

A client whose `graphCommit` is not the commit the store now holds its coverage at aligned its files in coordinates the store no longer has: the line-precise coverage lookup is skipped for every file with the reason `baseline-moved`, the comment says so, and the link and spec findings still run. *(added 2026-11-25)* ([validated by skips the line-precise lookup but keeps the link findings when the graphCommit the client sent is not the mirror's coverage commit @efd36553](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L105), [validated by reads no coverage when the client aligned its files against another baseline, keeps the link findings and says the baseline moved @33330f0b](libs/shared/src/work/spec-trace/trace-impact.test.ts#L438), [validated by reads coverage when the client aligned its files against the store's baseline @014aab75](libs/shared/src/work/spec-trace/trace-impact.test.ts#L461), [validated by tells the reader the line-precise coupling was skipped because the graph moved past the run's baseline @eb914885](libs/shared/src/work/spec-trace/trace-impact.test.ts#L560))

The `status:"ok"` branch is exercised through a trace port fake that answers what the Dgraph walk was seeded with: the comment names the statement an implementation link, a covering test, a changed test file or an edited spec couples to, as the graph walk did, and nothing for a file no statement links. *(amended 2026-11-25, re-cinq/lore#5071: was exercised against a live Dgraph.)* ([validated by names $name in its comment @be287d9d](libs/shared/src/work/spec-trace/trace-impact.test.ts#L366), [validated by surfaces a statement whose covering test ran a changed line, with the test selector @69aef9bc](libs/shared/src/work/spec-trace/trace-impact.test.ts#L393), [validated by couples a spec-only diff with no changed code to the statement whose text it edited, per #1076 @ea4ef309](libs/shared/src/work/spec-trace/trace-impact.test.ts#L577))

Every statement the store links counts, not only the first 12 the coupling read answers by default, and two statements of identical text under different headings stay two findings. ([validated by couples all 13 statements that link a changed file, past the 12 the coupling read answers by default @5d8299a5](libs/shared/src/work/spec-trace/trace-impact.test.ts#L596), [validated by names two identical statements under different headings as two findings @ba3c44cf](libs/shared/src/work/spec-trace/trace-impact.test.ts#L612))

The check reports no orphaned statement and its comment says removed coverage is not checked, since finding one needs every statement's whole coverage footprint, which the trace port does not serve. *(amended 2026-11-25, re-cinq/lore#5071: it flagged a statement whose only covering range the diff deleted.)* ([validated by reports no removed coverage and says in its comment that it does not check for it @4bcff83a](libs/shared/src/work/spec-trace/trace-impact.test.ts#L682))

Under `utopia` the route logs one debug line per report naming the repo, the backend, how many files, docs and statements it read and how many milliseconds it took. *(added 2026-11-26)* ([validated by logs one debug line with the repo, the backend and the time the report took under LORE_TRACE_BACKEND=utopia @08837235](apps/lore-api/src/transport/routes/impact/impact-route.test.ts#L150))

A 400 for a URL that does not resolve to `owner/repo` cannot be reached through
the dispatcher (the route regex already requires two path segments before
`/impact`). *(untested: defensive guard unreachable via the matched route.)*

## Out of Scope

- The `computeImpact` graph-walk algorithm and annotation/comment formatting —
  owned by `@re-cinq/lore-shared` (`spec-trace/trace-impact.ts`).
- The advisory GitHub Action that renders `annotations` / `comment`.
- Populating the spec-traceability graph — owned by the test-report / coverage
  ingest routes + the deferred projection layer.
