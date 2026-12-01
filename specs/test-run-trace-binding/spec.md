# Feature Specification: Test-Run ↔ Statement Binding

| Field          | Value                                                                                   |
|----------------|-----------------------------------------------------------------------------------------|
| Feature        | Test-Run ↔ Statement Binding                                                             |
| Status         | In Progress                                                                                |
| Created        | 2026-06-11                                                                               |
| Owner          | Platform Engineering                                                                     |
| Decision       | [ADR-023](../../adrs/ADR-023-test-run-trace-binding.md) — derive descriptor spec anchors from inline spec links |
| Consumes       | [`spec-test-coverage`](../spec-test-coverage/spec.md) — the inline `([validated by](test.ts#Lnn))` links |
| Feeds          | [`spec-traceability-graph`](../spec-traceability-graph/spec.md) — `ingestTestReport`'s anchor path (`Statement.validated_by` / `violated`) |

Test-Run to Statement Binding adds a pure inverter that derives each test descriptor's spec anchor from the inline `([validated by](test.ts#Lnn))` links, joining the spec side's static links with the run side's pass/fail so the graph's high-value `violated` signal is finally populated.

## Problem Statement

The deterministic test-report pipeline is built and live: on every push to
`main`, [`lore-tests.yml`](../../.github/workflows/lore-tests.yml) runs the
test-interface and POSTs ~2.4k `{commit, branch, tests, results}` to
`/api/repos/:o/:r/test-report`, which the agent projects into the graph via
[`ingestTestReport`](../../libs/shared/src/work/spec-trace/ingest-test-report.ts).

But that projection writes a `Statement.validated_by` / `Statement.violated`
edge **only** when a `TestDescriptor` carries a `spec` anchor (`path#ordinal`)
or its describe-chain *sentence-matches* a statement's text. The producer
([`descriptorsFromVitestList`](../../libs/shared/src/domain/spec-trace/trace-descriptors.ts))
emits **no `spec` anchor**, and conventional `describe("functionName", …)`
tests do not sentence-match statement prose. So the run side knows every test's
pass/fail but never attaches it to the statement — the **`violated` signal, the
single highest-value thing the coupling source ranks on, is structurally
starved.**

Meanwhile the *spec* side already encodes the link: each statement carries an
inline `([validated by `name`](path/to/test.ts#L<line>))` parenthetical that
[`projectSpecFile`](../../libs/shared/src/work/spec-trace/project-spec-file.ts) turns into
a `VALIDATED_BY` edge. The two halves never meet: the static link says *which*
test should validate a statement; the dynamic run knows *whether it passed* —
but nothing joins them.

## Solution

A pure inverter, `bindDescriptorsToSpecLinks`, over a repo's spec markdown plus
its parsed `TestDescriptor`s. It reuses
[`linksForStatements`](../../libs/shared/src/domain/spec-link-parser.ts) to read every
statement's inline test links, indexes them by `(test path, line, hash)`, and stamps
`descriptor.spec = `${specPath}#${ordinal}`` on each descriptor a link names.
Since 2026-11-05 a descriptor carries `anchorHash`, the content hash of its
declaration line stamped by `lore-code-trace`, and a link whose hash equals it
binds that descriptor wherever the link's `#Lnn` points. A link whose hash is no
descriptor's declaration, one citing a line in a test's body, or a link with no
hash binds a descriptor whose file matches the link's path and whose
`[startLine, endLine]` span contains the link's line. The producer (`list-tests.mjs`) calls it after segmentation, so anchored
descriptors arrive at `/test-report` and `ingestTestReport`'s existing anchor
path fires deterministically — `validated_by` on every run, `violated` whenever
that exact linked test fails. ([validated by `stamps anchorHash before bindDescriptorsToSpecLinks so hashed links bind across stale line numbers while unhashable lines fall back to line ranges`](scripts/list-tests-anchor-hash.acceptance.test.mjs#L32))

Zero LLM, zero new graph code.

**Producer constraint (discovered live).** The inline links are line-precise
(646/646 carry `#Lline`), but `vitest list --json` emits only `{name, file}` —
descriptors are **line-blind**, so the binder has nothing to match a link's line
against and binds nothing on real data. The binding therefore depends on a
deterministic **per-`it` line resolver**: parse each test file, locate the
`it`/`test` declaration matching a descriptor's leaf name, and attach its
`[startLine, endLine]` span. Only then can the line-precise links bind. The
resolver is the prerequisite increment; the binder above is correct but inert
without it.

A second, smaller cut closes the observability hole: the agent's spec-trace
trigger discards `ingestTestReport`'s result counts and the HTTP endpoint
returns a naive guess. The real `{validatedBy, violated, coverageNodes}` is
logged/audited so a run's true graph effect is visible.

## Acceptance Criteria

### Line resolution (the prerequisite)

Each descriptor is stamped with the `[startLine, endLine]` of the `it`/`test`
declaration whose string matches its leaf name; a declaration's span runs to the
next declaration's line minus one, or end of file for the last.
([validated by `resolve-test-lines.test.ts@aaf88643`](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L29))

`it.skip` / `it.only` and other modifiers resolve, and the final test's span
runs to end of file.
([validated by `resolve-test-lines.test.ts@1660cf7d`](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L39))

A descriptor whose leaf name matches no declaration is returned unchanged
(line-blind), so the binder skips it.
([validated by `leaves a descriptor whose leaf name matches no declaration unchanged` @3b537704](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L46), [validated by `resolve-test-lines@3b537704`](libs/shared/src/work/spec-trace/resolve-test-lines.test.ts#L46))

### Producer (descriptors from the runner list)

`descriptorsFromVitestList` turns one vitest list entry into a per-`it`
descriptor carrying `id`, `name`, `file`, and the enclosing describe chain as its
`suite` (omitted for a top-level `it`); it drops a stale `dist/` path that is not
under `<pkg>/src/`, keeps two `it`s in the same file as two distinct descriptors,
and groups descriptor ids by file in first-appearance order.
([validated by `trace-descriptors@f57a267c`](libs/shared/src/domain/spec-trace/trace-descriptors.test.ts#L8), [validated by `trace-descriptors@334ee236`](libs/shared/src/domain/spec-trace/trace-descriptors.test.ts#L29), [validated by `trace-descriptors@79b83410`](libs/shared/src/domain/spec-trace/trace-descriptors.test.ts#L42), [validated by `trace-descriptors@97dbd16f`](libs/shared/src/domain/spec-trace/trace-descriptors.test.ts#L51), [validated by `trace-descriptors@61ab5cfd`](libs/shared/src/domain/spec-trace/trace-descriptors.test.ts#L68))

### Binding (the inverter)

A descriptor whose `file` matches an inline test link's path and whose
`[startLine, endLine]` span contains the link's line is stamped with that
statement's anchor, `specPath#ordinal`.
([validated by `bind-descriptors-to-spec-links.test.ts@e746ccd8`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L36))

A descriptor that matches **no** inline test link is returned unchanged, with
no `spec` anchor.
([validated by `bind-descriptors-to-spec-links.test.ts@c8ffc853`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L42))

A descriptor that already carries a `spec` anchor is left untouched — a
hand-authored anchor wins over a derived one.
([validated by `bind-descriptors-to-spec-links.test.ts@0c0ceab1`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L51))

A descriptor with no `startLine`/`endLine` is returned unchanged, since line
containment cannot be evaluated.
([validated by `bind-descriptors-to-spec-links.test.ts@a3d60a84`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L60))

When a descriptor's span contains links resolving to **more than one** distinct
statement, it is stamped with **all** of them as a `string[]`, so one test
validating several statements links them all.
([validated by `bind-descriptors-to-spec-links.test.ts@9d24b434`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L69))

A descriptor's `spec` — one anchor (string), several (`string[]`), or none — is
parsed into a list of `{specPath, ordinal}`, dropping any entry that does not
parse.
([validated by `spec-anchor.test.ts@7a045c3c`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L28), [validated by `spec-anchor@bfb9f3bf`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L5), [validated by `spec-anchor@162a743d`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L12), [validated by `spec-anchor@bcc9c166`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L16), [validated by `spec-anchor@4d77e83d`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L22), [validated by `spec-anchor@aeffcea4`](libs/shared/src/domain/spec-trace/spec-anchor.test.ts#L37))

Link paths and descriptor files are compared after normalizing a leading `./`
or `/`, so repo-root-relative and dot-relative forms match.
([validated by `bind-descriptors-to-spec-links.test.ts@9a6b7d01`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L81), [validated by `bind-descriptors-to-spec-links@dd8c73aa`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L105))

A link with no `#Lline` anchor seeds no `(path, line)` index entry and binds
nothing.
([validated by `bind-descriptors-to-spec-links.test.ts@605b0bb1`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L90), [validated by `bind-descriptors-to-spec-links@14ccf02d`](libs/shared/src/work/spec-trace/bind-descriptors-to-spec-links.test.ts#L120))

### Observability

> **2026-10-02.** This describes Lore's own Floor (`apps/floor`), which was deleted (`specs/external-floor` FR16.10); it is kept as the record of what the old engine did.

`ingestSpecTrace` returns the real `{validatedBy, violated, coverageNodes,
coversEdges}`, and the lore-api test-report ingest surfaces it as a one-line log
plus a `spec_trace_ingest` audit row per ingest — replacing the fire-and-forget
discard — so a run's real graph effect is observable.
([validated by `logs one summary line with the SpecTraceOutcome counts on a default-branch test-report ingest` @4c6c072b](apps/lore-api/src/transport/routes/ingest/spec-trace-ingest-audit.acceptance.test.ts#L25), [validated by `writes one spec_trace_ingest audit row with the SpecTraceOutcome counts on a default-branch test-report ingest` @08176581](apps/lore-api/src/transport/routes/ingest/spec-trace-ingest-audit.acceptance.test.ts#L50), [validated by `audits nothing for a test-report delta refused as stale with a 409` @e4c2beda](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1893), [validated by `audits nothing for a feat/x test-report delta` @e4c77b05](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1910), [validated by `audits nothing for a deletion-only test-report delta with no report` @baf42a35](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1924), [validated by `audits nothing for a test-report delta whose report is null, refused with a 400` @b89af99a](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1938), [validated by `audits nothing and answers 500 when the report ingester throws` @c7ccb01d](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1952), [validated by `audits nothing when the stored commit moves during projection and settle answers 409` @4be7d790](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1972), [validated by `audits nothing and answers 500 when pruning deleted test files throws` @d6919569](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L1991), [validated by `logs the failure and still answers 200 when the spec_trace_ingest audit write fails` @6b6ef6f9](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L2012), [validated by `logs and audits each chunk of a chunked test-report upload, including the one that leaves the state pending` @8c2af6b0](apps/lore-api/src/transport/routes/ingest/ingest-delta.test.ts#L2045))


## Out of Scope

- The sentence-resolution path (`groupStatementsBySentence`) — unchanged; it
  remains the fallback for describe-chains that mirror statement prose.
- The `drifted` signal (link points at moved code) — owned by the drift-check
  path, not this binding.
- Re-emitting descriptors for non-platform repos: onboarded repos inline their
  own list/run via `LORE_TESTS_INSTRUCTION`; teaching that template to derive
  anchors is a follow-up.

## Amendment (2026-09-10): the report's branch is consumed

The `TestReport` carried `branch` from the start and nothing downstream read it.
It is read now. The ingress that receives a report — the Floor's ci-tests hook,
or lore-api's incremental ingest route — compares that branch with the repo's
default branch, and a report for any other branch is ingested into that
branch's overlay instead of the repo's `main` graph, with its head commit
stamped on the overlay anchor as the coordinate its line numbers are expressed
in. *(amended 2026-11-25, ADR-052)* Branch overlays are dropped: a report for
any other branch is kept in `pipeline.test_reports` and projected nowhere. The `lore-code-trace` binary needs no flag for this: the branch it already
reads from git is the whole routing key.

A report for the default branch, for a detached `HEAD`, or naming no branch at
all is unchanged in every respect: it writes `main`'s chunks and stamps `main`'s
baseline exactly as before. See
[`spec-traceability-graph/data-model.md`](../spec-traceability-graph/data-model.md)
for the overlay's addressing and lifecycle, and issue #1769 for why the loop
needed it.
