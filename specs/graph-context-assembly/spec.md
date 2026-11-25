# Feature Specification: Graph-Enriched Context Assembly

| Field          | Value                                                                                   |
|----------------|-----------------------------------------------------------------------------------------|
| Feature        | Graph-Enriched Context Assembly                                                          |
| Status         | In Progress                                                                                |
| Created        | 2026-06-10                                                                               |
| Owner          | Platform Engineering                                                                     |
| Decision       | [ADR-021](../../adrs/ADR-021-graph-derived-context-source.md) — graph-derived, signal-ranked context source (extends [ADR-020](../../adrs/ADR-020-context-assembly-xml-and-relevance.md)) |
| Consumes       | [`spec-traceability-graph`](../spec-traceability-graph/spec.md) — `Statement` + `validated_by`/`decided_by` edges |
| Sibling        | [`project-test-interface`](../project-test-interface/spec.md) — the `violated`/coverage signal this ranks on |

Graph-Enriched Context Assembly projects the spec-traceability graph into `lore_assemble_context`, deterministically ranking the statements coupled to a task by signal so broken contracts and the ADRs that govern the code surface first, instead of relying on vector similarity alone.

## Problem Statement

`lore_assemble_context` retrieves chunks by vector similarity and fuses them
with RRF. That answers *"what text looks like the query"* — it does not
answer *"what intent governs this code, and is that intent currently
honored."* Two failure modes follow:

- **Constraint loss.** The ADR that decided a boundary is scattered far
  from the code it governs, so an agent re-litigates a settled decision.
- **No signal ordering.** A spec statement whose contract is *broken*
  (`violated`) is the single highest-value thing to hand an agent about to touch coupled
  code — but it is not *similar* to the query, so similarity search
  never ranks it first.

The traceability graph already holds the missing structure: each
`Statement` carries its testability, its `violated` flag, the
tests that `validated_by` it, and the ADR that `decided_by` it. The
context assembler should project that structure into a ranked,
deduplicated, budget-capped block — **deterministically, zero-LLM**.

## Solution

A pure projection, `assembleGraphContext`, from a Dgraph query result of
the spec `Statement`s coupled to a task into a `GraphContextBlock`: the
statements ranked by signal, plus the distinct ADR refs and test
selectors to hydrate alongside them. The I/O wrapper that runs the DQL is
a thin seam over the injected `DgraphClientPort`, mirroring
[`fetchTraceDocument`](../../libs/shared/src/domain/spec-trace/assemble-trace-document.ts).
The projection and its wrapper live in
([`graph-context.ts`](libs/shared/src/outbound/spec-trace/graph-context.ts)).

## Acceptance Criteria

A statement's signal is the highest-priority condition it meets, in the
order `violated` > `untested` > `normal`.
([validated by ranks statements violated > untested > normal and dedups by xid @495afebe](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L5))

Statements are ranked by signal descending, so a `violated` statement
precedes an `untested` or `normal` statement.
([validated by ranks statements violated > untested > normal and dedups by xid @495afebe](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L5))

A `Statement` reachable through more than one seed appears once in the
block, deduplicated by its `Statement.xid`.
([validated by ranks statements violated > untested > normal and dedups by xid @495afebe](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L5))

A testable statement carrying no `validated_by` test link has signal
`untested`; an `untestable` statement is `normal` regardless of its
links.
([validated by classifies an untestable statement as normal regardless of links @f2ec84a4](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L76))

The block exposes the distinct ADR file paths across all ranked
statements as `adrRefs`, in first-appearance order after ranking.
([validated by `collects per-statement links and distinct block-level adrRefs and testSelectors` @211c713a](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L95))

The block exposes the distinct test file paths across all ranked
statements as `testSelectors`.
([validated by `collects per-statement links and distinct block-level adrRefs and testSelectors` @211c713a](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L95))

When the ranked statements exceed the budget limit, the block keeps the
highest-signal `limit` statements and reports `truncated: true`.
([validated by keeps the highest-signal limit statements and reports truncated when over budget @f7a3978b](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L148))

An empty query result projects to an empty block with no statements, no
refs, and `truncated: false`.
([validated by `projects an empty result to an empty block` @450f0ea2](libs/shared/src/outbound/spec-trace/graph-context.test.ts#L181))

### Wiring into `lore_assemble_context`

The block projects into context items — one per statement, prefixed with its
`[signal]`, the spec path/section, the statement text, its governing ADR
labels, and its coupling tests — scored by signal so `violated` outranks
`untested` — but only among the statements the query actually names. Severity
orders what survives; it does not decide what survives. Ranking on signal alone
made the source query-blind: it took the repo, never the question, so the same
most-violated statements rode along in every bundle at score 1.0 and spent the
section's budget on whatever was worst rather than on whatever was asked about.
A statement now scores `signal x share-of-query-terms-it-mentions` and is
dropped at zero, so an unrelated question gets an empty section rather than
somebody else's violations.
([validated by `formats each statement with its signal, ADRs, and tests; violated outscores untested` @eea863d3](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L48), [`keeps the auto-merge statement and drops the station one for 'auto-merge squash policy'` @9034d6d7](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L64), [`returns nothing when no statement shares a term with the query` @e0d27a7c](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L101))

The `coupling` source is **fail-soft**: it returns `disabled` (no items) when no
graph client is wired (`LORE_DGRAPH_HTTP` unset), so the rest of assembly is
unaffected.
([validated by `returns disabled when no graph client is wired` @58a56bbf](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L118))

When a graph is present, the source reads the repo's coupled statements through
the trace port and projects them into items, the violated statement first.
([validated by `projects coupled statements from the graph into sources` @da159c36](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L125), [`ranks the violated statement the graph source answers first` @16f1aa16](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L162))

*(amended 2026-11-25, re-cinq/lore#5080)* The source asks the port for every
coupled statement of the repo, keeps those the query names, and only then caps
the section at 12 in the block's rank: a cap applied first left out a statement
the query names behind a dozen it does not, and emptied the section. ([validated by keeps the 15th of 15 linked statements, the only one naming squash merge, by asking for every statement before it filters @2bfae7a5](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L221), [validated by caps the section at 12 of 15 statements the query names @d2b60fd6](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L244))

An empty `GraphContextBlock` projects to an empty item list, contributing nothing
to the assembly.
([validated by `returns an empty list for an empty block` @d9f1d34d](libs/shared/src/outbound/project/knowledge/context-assembly.test.ts#L107))

The `coupling` source is wired into the `implementation` and `review` templates;
the `/api/context` handler passes the (possibly-null) trace port from
`traceFromEnv(process.env)` to `assembleContext` as `graph`, and the coupling
source reads the block through that port's `graphContext`, so a trace port over
another graph store serves it unchanged.

*(amended 2026-11-25, re-cinq/lore#5080)* `/api/context` and the context evals
pass `contextTrace` (`libs/shared/src/outbound/project/graphless-project.ts`),
the port the trace routes use: under `LORE_TRACE_BACKEND` `utopia` or `both` it
reads the Utopia mirror whether or not Dgraph is set, and under `lore` with no
Dgraph there is no port, so the section answers disabled. ([validated by hands the assembly a coupling port that reads the Utopia mirror's specs when LORE_TRACE_BACKEND is utopia and no Dgraph is set @1a30a6a1](apps/lore-api/src/work/context/template-assembly.test.ts#L44), [validated by hands the assembly no coupling port under lore with no Dgraph, so the section answers disabled @7b89a273](apps/lore-api/src/work/context/template-assembly.test.ts#L58))

## Out of Scope

- The vector seeding step that picks *which* statements to expand from
  (this feature ranks an already-resolved coupled set).
- The code-seeded path — covered by
  [`trace-impact`](../../libs/shared/src/work/spec-trace/trace-impact.ts).
- The live A/B measurement gate (rejection-rate / review-comment count) before
  the `coupling` section is promoted in template ordering (ADR-021 §4).
