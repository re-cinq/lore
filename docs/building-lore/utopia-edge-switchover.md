# Moving a relation from statement items to edges in Utopia

*2026-12-12. Goes with re-cinq/utopia RC-055 and ADR-052's amendment of 2026-12-10 (agreed 2026-12-12). Needs Utopia `0.1.0-re.104` or later: the edge-set route is in `0.1.0-re.102`, and the reference each end of an edge carries, which Lore writes and reads, in `0.1.0-re.104`.*

> **Use these steps on a test deployment first.** lore-api no longer refuses to start with relations in `LORE_UTOPIA_EDGE_RELATIONS`, and that setting no longer moves anything: each repository moves on its own, relation by relation, through its own state in `settings.utopia.edge_relations`. The reads move with each relation once its state is `edges`. What is still missing:
>
> - The job that brings the repositories to the target in `LORE_UTOPIA_EDGE_RELATIONS`, pushing each repository and waiting for the recompute between the states, is the next step. Until it is built, the states are set by hand, as below.
> - While a relation is at `draining` or `writing`, the items no longer carry it and the reads do not follow its edges yet: its links are in neither place a reader looks. Keep those states short.
> - Since Utopia `0.1.0-re.104` (re-cinq/utopia#232), neither an ontology import nor the aligner binds a phrase to a relation that an edge set of the knowledge base already holds: a base that holds a set of the relation keeps its phrase off through a new ontology version. A base that holds no set of the relation yet, such as one set up after the relation moved, still has the phrase bound by its import, and Utopia refuses its sets until the phrase is unbound in that base (step 3 below).
> - Sets written before Lore wrote references (no deployment has any) carry lines only. Push the repository once more, so each set is written with its references.

Lore writes the links of code, tests and documents to Utopia in one of two ways. While a relation is a **statement**, it travels inside the statement items, and Utopia extracts it, aligns its phrase and recomputes the typed fact. Once it is an **edge**, Lore writes it through `PUT /sources/{id}/edge-sets` as a typed fact, and Utopia starts no job.

One relation must never be both. If an edge write met a typed row that a statement made, the next recompute could retire that row while the set still holds it. RC-055 therefore accepts only an `eternal` relation that no phrase is bound to. Each relation moves on its own, in the order below.

## The setting

Each repository holds its own state per relation in `settings.utopia.edge_relations`, in this order:

- **`statements`** (or not named): the relation stays in the statement items, as before.
- **`draining`**: the items leave the relation out, and no edge is written.
- **`writing`**: the items leave it out, and it is written as edges. The reads still follow the items.
- **`edges`**: it is written as edges, and the reads that start from code (VS Code extension, explain, context assembly) follow its edges, at the `file-lines` node level.

The relations that may move are `covers`, `validated_by`, `violated_by`, `implemented_by` and `decided_by` (`libs/shared/src/domain/utopia/edges/edge-assumptions.ts`). `validated_by` and `violated_by` always have the same state, and neither may be ahead of `covers`. A repository whose states break these rules, or name another relation or state, is written and read as if every relation were at `statements`, and lore-api logs the problem with the repository's name each time it reads the settings.

Each test file's and document's write holds the repository's edge-state lock shared from before its first edge write or delete until its edge and ledger writes are done, and reads the states under it: its items and sets follow the states as they stand when its write starts, not when its push began. A change of the states takes the same lock exclusive, so it waits for the writes running, and every write after it reads the new states. In code, `changeEdgeStates(pool, repo, states)` (`apps/lore-api/src/outbound/utopia/edge-states.ts`) checks the new states, takes the lock, finds the one row of the repository in any case and writes them; it refuses a name two rows hold apart only in case. The settings page (`PUT /api/repos/{owner}/{repo}/settings`) keeps `edge_relations` as stored, whatever its patch says. By hand, take the lock in the same session as the update, for example `covers` at `draining` for one repository:

```sql
SELECT pg_advisory_lock(hashtext(lower('owner/repo')), hashtext('/edge-states'));
SELECT full_name FROM lore.repos WHERE lower(full_name) = lower('owner/repo'); -- exactly one row, else stop
UPDATE lore.repos
SET settings = jsonb_set(
  (CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END)
    || jsonb_build_object('utopia', CASE WHEN jsonb_typeof(settings->'utopia') = 'object' THEN settings->'utopia' ELSE '{}'::jsonb END),
  '{utopia,edge_relations}',
  COALESCE(settings->'utopia'->'edge_relations', '{}'::jsonb) || '{"covers": "draining"}'::jsonb
)
WHERE full_name = 'Owner/Repo'; -- the name the SELECT gave
SELECT pg_advisory_unlock(hashtext(lower('owner/repo')), hashtext('/edge-states'));
```

The writes read the state each time they write a file or document, and the reads each time they are asked, so no deploy is needed. The settings row is found whatever case the repository's name is spelled in.

`LORE_UTOPIA_EDGE_RELATIONS` (Helm: `lore-api.utopia.edgeRelations`) names only the target the coming switch-over job brings the repositories to, in its old form:

```
covers:edges,validated_by:drain
```

It changes neither a write nor a read. A relation that may not be an edge, or a phase other than `drain` or `edges`, stops lore-api at boot and names the bad entry.

No installation wrote edge sets before the states per repository: no deployment set `LORE_UTOPIA_EDGE_RELATIONS` or the earlier preview switch, so no ledger holds set keys from that time.

## What an edge carries

An edge joins two files. Each end carries the lines it relates and a reference that names what stands there, so a read does not depend on the lines staying where they were:

- **A statement end** (a spec or ADR) carries the statement's name, the one its statement item has. The read takes the statement of that name in the document as it stands. A sentence inserted above it, or a second sentence on its line, changes nothing.
- **A test end** carries the test's name, `<repo>:<test file>::<title>`. A `covers` edge has it, with the test's own lines, only where the tests of one file ran different lines of a source file; a read then names the tests that ran a line. A test report usually measures coverage per test file: every test of the file has the same ranges, the `covers` edges name no test, and a read names every test of the file.
- **A code end of a link that cites its line by hash** (`name@1a2b3c4d`) carries that hash. The read places the link on the line the definition with that hash stands on now.

Utopia stores a reference and returns it; it never resolves one. A reference has at most 512 bytes: a longer test name is written as its first bytes and a hash, and any other reference over the limit is left off. An edge without a reference, or whose reference names nothing any more, is read by its lines.

## Order of a document's pushes

A document's pushes are ordered by a number each draws from the sequence `lore.utopia_doc_push_order` (migration 0163). After a rollout, `SELECT has_sequence_privilege('lore', 'lore.utopia_doc_push_order', 'USAGE')` must answer `t` for the role lore-api connects as (`lore`), and `SELECT last_value FROM lore.utopia_doc_push_order` must rise after a document push.
A push that cannot read the sequence still runs, unordered (the last writer wins, as before the order existed): it logs `[utopia-push-order] <repo>: lore.utopia_doc_push_order unreadable, push not ordered: <Postgres error>` and counts `lore_utopia_push_order_fallbacks_total`, which should stay at 0.
A push whose set write its lock held back, because a push that drew a later number wrote the set, logs `[utopia-doc-order] <repo> <path>: set not written, a push that drew a later number wrote it (held <key>, recorded <key>)` and counts `lore_utopia_doc_sets_held_back_total`.
The documents whose held-back push had landed its items, which the next backfill pushes again: `SELECT repo, substring(path from length('/edge-phases:doc:') + 1) AS document, updated_at FROM lore.utopia_pushed_items WHERE path LIKE '/edge-phases:doc:%' AND external_ids = ARRAY['(items: overtaken)'] ORDER BY updated_at DESC;`

## Before the first relation

Utopia refuses an edge whose ends lie outside the relation's domain or range. Lore ontology version 13 widens them to files (a test file `covers` a source file; a spec or ADR is `validated_by`, `violated_by`, `implemented_by` or `decided_by` a file). The first mirrored push after lore-api ships version 13 imports it into each knowledge base (spec FR8.1). An import binds the phrases of the relations the base holds no edge set of (RC-054), so let it happen before any phrase is unbound below.

## Steps for one relation `R` in one repository

1. **Drain.** Set `R` to `draining` in the repository's `edge_relations`. Then push the repository once: a full coverage mirror for `covers`, `validated_by` and `violated_by`, and a docs backfill for `validated_by`, `implemented_by` and `decided_by`. The items are pushed again without `R`. Items that disappear completely are tombstoned and swept.
2. **Wait for the recompute.** In the repository's knowledge base, the typed facts of `R` that come from the `test-coverage` source must reach zero. They also must not come back after one more push. While a recompute of the base runs, wait for it to finish.
3. **Unbind the phrase.** In Utopia's review page, set the phrase of `R` to "no attribute" (`POST /api/v1/kbs/{kb}/review/alignment/phrases/{binding_id}` with no `property`). Do this in the knowledge base of the repository. Once the base holds a set of `R` (step 4), an ontology import leaves the phrase off (Utopia `0.1.0-re.104`); between this step and the first set, an import binds it again, so do not re-import the Lore ontology then, or repeat this step after it.
4. **First edge write.** Set `R` to `writing`. Push the repository once more. Every test file and document now writes its sets.
5. **Check the edges.** `GET /api/v1/kbs/{kb}/sources/{test-coverage source}/edges?name=<repo>:<a source file>` answers the file's edges with their lines and references: a document's link names its statement in `subject_ref`, and a `covers` edge names its test in `subject_ref` where the tests of its file ran different lines. Utopia's job queue for the base has no new document job from the push.
6. **Move the reads.** Set `R` to `edges`. The code reads of the repository now follow `R`'s edges.

Move `validated_by` and `violated_by` through these steps together: set both in one update.

To go back, do these steps in order. Take `validated_by` and `violated_by` back together, and both before `covers`: a repository whose outcomes are ahead of `covers` reads as all statements, for every relation. A state may change while a push of the repository runs, as long as it changes under the edge-state lock, as above: the push's next file or document writes under the new state. Two parts still follow the states the push began with: a document's statement items, and every write of a push that began with all relations at `statements`, which writes no set. Neither deletes a set, except a deleted document's, whose sets go while the ledger holds any; only a document deleted by a push that began with all relations at `statements` keeps its sets, as that push has no edge writer; such an item is right again on the file's or document's next push, so push the repository once more after each change, as the steps do.

1. Set `R` back to `draining`. The reads follow the items again. Push the repository once, as in step 1. Each test file and document writes its sets again without `R`. A set that has no edge left is deleted. Do not delete a set by hand: a document's set (`doc:<path>`) and a test file's outcome set (`test:<file>#outcome`) can hold other relations that are still edges.
2. Bind the phrase of `R` again in the repository's knowledge base.
3. Set `R` to `statements`, or remove it from `edge_relations`. Push the repository once more. The items carry `R` again.

A set key past Utopia's 1,024 bytes, with the longest part suffix it can get, is written in a short form: its first 900 bytes, `%~` and the SHA-256 of the whole key.

The set keys a file wrote are in `lore.utopia_pushed_items`: the sets that landed under `/edge-sets:<key>`, and the writes and deletes that have not landed yet under `/edge-sets-open:<key>` (a delete starts with `-`). Check both rows: a set whose delete failed is only in the open row, and it is still in Utopia until a later push deletes it.

## Order across relations

Move `covers` first: it carries most of the load. Then `validated_by` and `violated_by` together, because one report can flip a test from one to the other; lore-api reads a repository whose outcomes are apart, or ahead of `covers`, as all statements. Then `implemented_by` and `decided_by`. Test items and their `.lines` items are no longer pushed at the `file-lines` node level once `covers`, `validated_by` and `violated_by` are all moved; while only `covers` is moved, a test's `.lines` item keeps where the test stands and drops the ranges it covered.
