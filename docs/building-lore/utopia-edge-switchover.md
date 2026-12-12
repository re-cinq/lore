# Moving a relation from statement items to edges in Utopia

*2026-12-12. Goes with re-cinq/utopia RC-055 and ADR-052's amendment of 2026-12-10 (agreed 2026-12-12). Needs Utopia `0.1.0-re.102` or later, the first release with the edge-set route.*

> **Do not use these steps on a deployment people work on yet.** lore-api refuses to start with any relation in `LORE_UTOPIA_EDGE_RELATIONS` unless `LORE_UTOPIA_EDGE_PREVIEW=1` is set. The write path is built. The switch-over around it is not:
>
> - The reads change only when four relations are all at `edges`, and for every repository at once. Between the first and the last step, moved links are in neither place a reader looks.
> - A knowledge base set up, or given a new ontology version, after a phrase was unbound has the phrase bound again, and Utopia refuses its sets.
> - The ledger does not tell a set that landed from one that was only attempted.
> - A set over one request keeps its links in the statement items, where nothing reads them after the phrase is unbound.
> - An edge carries lines only: a sentence inserted above a statement, or a definition that moved, leaves it pointing at the old place until its file is pushed again.
>
> The steps below describe the hand procedure the preview follows. They are replaced by a job per repository that moves each relation and its reads together.

Lore writes the links of code, tests and documents to Utopia in one of two ways. While a relation is a **statement**, it travels inside the statement items, and Utopia extracts it, aligns its phrase and recomputes the typed fact. Once it is an **edge**, Lore writes it through `PUT /sources/{id}/edge-sets` as a typed fact, and Utopia starts no job.

One relation must never be both. If an edge write met a typed row that a statement made, the next recompute could retire that row while the set still holds it. RC-055 therefore accepts only an `eternal` relation that no phrase is bound to. Each relation moves on its own, in the order below.

## The setting

`LORE_UTOPIA_EDGE_RELATIONS` (Helm: `lore-api.utopia.edgeRelations`) names each moved relation with its phase:

```
covers:edges,validated_by:drain
```

- **not named**: the relation stays in the statement items, as today.
- **`drain`**: the items leave the relation out, and no edge is written.
- **`edges`**: the items leave it out, and it is written as edges.

The relations that may move are `covers`, `validated_by`, `violated_by`, `implemented_by` and `decided_by` (`libs/shared/src/domain/utopia/edges/edge-assumptions.ts`). Any other value stops lore-api at boot and names the bad entry.

The code reads (VS Code extension, explain, context assembly) switch to the edges by themselves once `covers`, `validated_by`, `violated_by` and `implemented_by` are all at `edges`. Until then they read the statement items.

## Before the first relation

Utopia refuses an edge whose ends lie outside the relation's domain or range. Lore ontology version 13 widens them to files (a test file `covers` a source file; a spec or ADR is `validated_by`, `violated_by`, `implemented_by` or `decided_by` a file). The first mirrored push after lore-api ships version 13 imports it into each knowledge base (spec FR8.1). An import binds phrases again (RC-054), so let it happen before any phrase is unbound below.

## Steps for one relation `R` in one environment

1. **Drain.** Add `R:drain` and deploy lore-api. Then push every repository once: a full coverage mirror for `covers`, `validated_by` and `violated_by`, and a docs backfill for `validated_by`, `implemented_by` and `decided_by`. The items are pushed again without `R`. Items that disappear completely are tombstoned and swept.
2. **Wait for the recompute.** In the repository's knowledge base, the typed facts of `R` that come from the `test-coverage` source must reach zero. They also must not come back after one more push. While a recompute of the base runs, wait for it to finish.
3. **Unbind the phrase.** In Utopia's review page, set the phrase of `R` to "no attribute" (`POST /api/v1/kbs/{kb}/review/alignment/phrases/{binding_id}` with no `property`). Do this in every knowledge base that holds Lore's sources. An ontology import binds phrases again (RC-054), so do not re-import the Lore ontology after this step, or repeat this step after it.
4. **First edge write.** Change `R:drain` to `R:edges` and deploy. Push every repository once more. Every test file and document now writes its sets. Check the lore-api log for `edge set(s) over one request kept in the statement items`: a set listed there keeps `R` in the items and is counted, never lost.
5. **Check the read.** `GET /api/v1/kbs/{kb}/sources/{test-coverage source}/edges?name=<repo>:<a source file>` answers the file's edges with their lines. Utopia's job queue for the base has no new document job from the push.

To go back, do these steps in order:

1. Set `R` back to `R:drain` and deploy. Push every repository once, as in step 1. Each test file and document writes its sets again without `R`. A set that has no edge left is deleted. Do not delete a set by hand: a document's set (`doc:<path>`) and a test file's outcome set (`test:<file>#outcome`) can hold other relations that are still at `edges`.
2. Bind the phrase of `R` again in every knowledge base.
3. Remove `R` from the setting and deploy. Push every repository once more. The items carry `R` again.

The set keys a file wrote are in `lore.utopia_pushed_items`: the sets that landed under `/edge-sets:<key>`, and the writes and deletes that have not landed yet under `/edge-sets-open:<key>` (a delete starts with `-`). Check both rows: a set whose delete failed is only in the open row, and it is still in Utopia until a later push deletes it.

## Order across relations

Move `covers` first: it carries most of the load. Then `validated_by` and `violated_by` together, because one report can flip a test from one to the other. Then `implemented_by` and `decided_by`. Test items and their `.lines` items are no longer pushed at the `file-lines` node level once `covers`, `validated_by` and `violated_by` are all moved.
