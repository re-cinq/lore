# Moving a relation from statement items to edges in Utopia

*2026-12-12. Goes with re-cinq/utopia RC-055 and ADR-052's amendment of 2026-12-10 (agreed 2026-12-12). Needs Utopia `0.1.0-re.102` or later, the first release with the edge-set route.*

> **Use these steps on a test deployment first.** lore-api no longer refuses to start with relations in `LORE_UTOPIA_EDGE_RELATIONS`, and that setting no longer moves anything: each repository moves on its own, relation by relation, through its own state in `settings.utopia.edge_relations`. The reads move with each relation once its state is `edges`. What is still missing:
>
> - The job that brings the repositories to the target in `LORE_UTOPIA_EDGE_RELATIONS`, pushing each repository and waiting for the recompute between the states, is the next step. Until it is built, the states are set by hand, as below.
> - While a relation is at `draining` or `writing`, the items no longer carry it and the reads do not follow its edges yet: its links are in neither place a reader looks. Keep those states short.
> - A knowledge base set up, or given a new ontology version, after a phrase was unbound has the phrase bound again, and Utopia refuses its sets.
> - The ledger does not tell a set that landed from one that was only attempted.
> - An edge carries lines only: a sentence inserted above a statement, or a definition that moved, leaves it pointing at the old place until its file is pushed again.

Lore writes the links of code, tests and documents to Utopia in one of two ways. While a relation is a **statement**, it travels inside the statement items, and Utopia extracts it, aligns its phrase and recomputes the typed fact. Once it is an **edge**, Lore writes it through `PUT /sources/{id}/edge-sets` as a typed fact, and Utopia starts no job.

One relation must never be both. If an edge write met a typed row that a statement made, the next recompute could retire that row while the set still holds it. RC-055 therefore accepts only an `eternal` relation that no phrase is bound to. Each relation moves on its own, in the order below.

## The setting

Each repository holds its own state per relation in `settings.utopia.edge_relations`, in this order:

- **`statements`** (or not named): the relation stays in the statement items, as before.
- **`draining`**: the items leave the relation out, and no edge is written.
- **`writing`**: the items leave it out, and it is written as edges. The reads still follow the items.
- **`edges`**: it is written as edges, and the reads that start from code (VS Code extension, explain, context assembly) follow its edges, at the `file-lines` node level.

The relations that may move are `covers`, `validated_by`, `violated_by`, `implemented_by` and `decided_by` (`libs/shared/src/domain/utopia/edges/edge-assumptions.ts`). `validated_by` and `violated_by` always have the same state, and neither may be ahead of `covers`. A repository whose states break these rules, or name another relation or state, is written and read as if every relation were at `statements`, and lore-api logs the problem with the repository's name each time it reads the settings.

Set a state by SQL on `lore.repos.settings`, for example `covers` at `draining` for one repository:

```sql
UPDATE lore.repos
SET settings = jsonb_set(
  COALESCE(settings, '{}'::jsonb),
  '{utopia,edge_relations}',
  COALESCE(settings->'utopia'->'edge_relations', '{}'::jsonb) || '{"covers": "draining"}'::jsonb
)
WHERE lower(full_name) = lower('owner/repo');
```

The writes read the state each time they mirror the repository, and the reads each time they are asked, so no deploy is needed.

`LORE_UTOPIA_EDGE_RELATIONS` (Helm: `lore-api.utopia.edgeRelations`) names only the target the coming switch-over job brings the repositories to, in its old form:

```
covers:edges,validated_by:drain
```

It changes neither a write nor a read. A relation that may not be an edge, or a phase other than `drain` or `edges`, stops lore-api at boot and names the bad entry.

## Before the first relation

Utopia refuses an edge whose ends lie outside the relation's domain or range. Lore ontology version 13 widens them to files (a test file `covers` a source file; a spec or ADR is `validated_by`, `violated_by`, `implemented_by` or `decided_by` a file). The first mirrored push after lore-api ships version 13 imports it into each knowledge base (spec FR8.1). An import binds phrases again (RC-054), so let it happen before any phrase is unbound below.

## Steps for one relation `R` in one repository

1. **Drain.** Set `R` to `draining` in the repository's `edge_relations`. Then push the repository once: a full coverage mirror for `covers`, `validated_by` and `violated_by`, and a docs backfill for `validated_by`, `implemented_by` and `decided_by`. The items are pushed again without `R`. Items that disappear completely are tombstoned and swept.
2. **Wait for the recompute.** In the repository's knowledge base, the typed facts of `R` that come from the `test-coverage` source must reach zero. They also must not come back after one more push. While a recompute of the base runs, wait for it to finish.
3. **Unbind the phrase.** In Utopia's review page, set the phrase of `R` to "no attribute" (`POST /api/v1/kbs/{kb}/review/alignment/phrases/{binding_id}` with no `property`). Do this in the knowledge base of the repository. An ontology import binds phrases again (RC-054), so do not re-import the Lore ontology after this step, or repeat this step after it.
4. **First edge write.** Set `R` to `writing`. Push the repository once more. Every test file and document now writes its sets.
5. **Check the edges.** `GET /api/v1/kbs/{kb}/sources/{test-coverage source}/edges?name=<repo>:<a source file>` answers the file's edges with their lines. Utopia's job queue for the base has no new document job from the push.
6. **Move the reads.** Set `R` to `edges`. The code reads of the repository now follow `R`'s edges.

Move `validated_by` and `violated_by` through these steps together: set both in one update.

To go back, do these steps in order. Take `validated_by` and `violated_by` back together, and both before `covers`: a repository whose outcomes are ahead of `covers` reads as all statements, for every relation. Do not change a state while a push of the repository runs: a push reads the state once at its start, so one that started at `draining` can delete the sets a later `writing` push wrote.

1. Set `R` back to `draining`. The reads follow the items again. Push the repository once, as in step 1. Each test file and document writes its sets again without `R`. A set that has no edge left is deleted. Do not delete a set by hand: a document's set (`doc:<path>`) and a test file's outcome set (`test:<file>#outcome`) can hold other relations that are still edges.
2. Bind the phrase of `R` again in the repository's knowledge base.
3. Set `R` to `statements`, or remove it from `edge_relations`. Push the repository once more. The items carry `R` again.

The set keys a file wrote are in `lore.utopia_pushed_items`: the sets that landed under `/edge-sets:<key>`, and the writes and deletes that have not landed yet under `/edge-sets-open:<key>` (a delete starts with `-`). Check both rows: a set whose delete failed is only in the open row, and it is still in Utopia until a later push deletes it.

## Order across relations

Move `covers` first: it carries most of the load. Then `validated_by` and `violated_by` together, because one report can flip a test from one to the other; lore-api reads a repository whose outcomes are apart, or ahead of `covers`, as all statements. Then `implemented_by` and `decided_by`. Test items and their `.lines` items are no longer pushed at the `file-lines` node level once `covers`, `validated_by` and `violated_by` are all moved; while only `covers` is moved, a test's `.lines` item keeps where the test stands and drops the ranges it covered.
