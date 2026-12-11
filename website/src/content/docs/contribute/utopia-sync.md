---
title: How Lore syncs with Utopia
description: How lore-api copies what it ingests into a Utopia knowledge base per repository, which event pushes which kind of data, how removed items leave, and what happens when a push fails.
sidebar:
  order: 4
---

This page is for contributors who work on Lore's Utopia mirror. It explains how lore-api reaches [Utopia](https://github.com/deeplethe/utopia), which event pushes which kind of data, and what happens when a push fails. The reasons behind the design are in [ADR-052](https://github.com/re-cinq/lore/blob/main/adrs/ADR-052-code-to-spec-graph-mirrored-in-utopia.md), and the testable requirements are in [the utopia-graph-mirror spec](https://github.com/re-cinq/lore/blob/main/specs/utopia-graph-mirror/spec.md).

Utopia is optional and off by default. An install turns it on with the lore-api chart's `utopia.enabled`. Without it, every mirror call is skipped, ingest works the same, and agents and developers read context from Lore's own store.

With it on, each onboarded repository gets its own knowledge base in Utopia. lore-api pushes the repository's specs, ADRs, tests, code links, commits, issues, pull requests, releases and memories into it, and agents read it back.

## When a change reaches Utopia

| You changed | It reaches Utopia | Run by |
| --- | --- | --- |
| A spec or ADR on the default branch | when `lore-ingest.yml` runs on that push | CI, then lore-api |
| `CLAUDE.md`, `AGENTS.md`, `runbooks/**`, `teams/**` | when `lore-ingest.yml` runs on that push | CI, then lore-api |
| Code on the default branch | on the next run of `lore-ingest.yml`, whose diff covers every commit since the last one Lore ingested | CI, then lore-api |
| A test, or its outcome | when `lore-tests.yml` runs on a push to the default branch, and in full every Sunday at 03:00 UTC | CI, then lore-api |
| A commit on the default branch | on GitHub's `push` webhook | stations, then lore-api |
| An issue or pull request | on GitHub's `issues` or `pull_request` webhook | stations, then lore-api |
| A tag or release | on GitHub's `release` or tag `create` webhook | stations, then lore-api |
| A memory or episode | as soon as it is written | lore-api |
| Anything above that was missed | every Sunday at 02:30 UTC, in the weekly backfill | stations, then lore-api |

Only lore-api talks to Utopia. The stations service and CI post to lore-api, and lore-api does the push.

## How lore-api connects

Three environment variables on lore-api decide what it can do.

| Variable | Effect when set |
| --- | --- |
| `UTOPIA_API_URL` | Turns the mirror on. Without it every mirror call is skipped ([`utopiaConfigured`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/utopia/utopia-client.ts)) |
| `UTOPIA_TOKEN` | A Utopia write token (`utp_pat_...`) of the Utopia user Lore acts as, the Lore person. It is used for every read, for creating sources and for the cleanup sweep |
| `UTOPIA_WORKSPACE_ID` | The workspace new knowledge bases are created in. With the two above it lets lore-api set a repository up with no person involved |

The lore-api chart sets them from its `utopia` block:

```yaml
utopia:
  enabled: true                 # sets UTOPIA_API_URL
  apiUrl: http://utopia.utopia.svc.cluster.local
  workspaceId: "<workspace id>"
  tokenSecret: utopia-token     # a Secret with the key `token`, sets UTOPIA_TOKEN
```

Lore uses two kinds of credential. Each source has its own push key, which Utopia returns when the source is created. Lore stores it in `lore.utopia_kind_sources` or `lore.utopia_memory_sources`, never in repository settings, because read routes serve settings. A push key can only push to its source. `UTOPIA_TOKEN` does everything else.

The client in [`utopia-client.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/utopia/utopia-client.ts) calls `${UTOPIA_API_URL}/api/v1` with a bearer token, the same way for every call.

| Rule | Value |
| --- | --- |
| Timeout | 30 seconds. Ontology imports, cleanup sweeps and re-extraction wait 5 minutes |
| A 429 or 5xx answer | sent again once, 500 ms later |
| A push that got no answer in time | sent again, twice at most, the second wait doubled. A call that creates something is not sent again |
| Any other error | fails the call |
| Items in flight | 4 at a time ([`push-items.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/utopia/push-items.ts)) |
| Item size | at most 200 statements and 60 KiB, because Utopia refuses a body over 64 KiB. Bigger documents are split ([`statements.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/utopia/statements.ts)) |
| Answers | `created`, `updated`, `unchanged` or `duplicate`. Lore counts `duplicate` as a failure |

## One knowledge base per repository

A repository's knowledge base is named `owner/repo`. It is set up in one of two ways:

- An admin calls `POST /api/repos/:owner/:repo/utopia/setup` with their own Utopia session token and workspace id. The token is used once and not stored.
- With `UTOPIA_TOKEN` and `UTOPIA_WORKSPACE_ID` set, the first push for a repository runs the same setup by itself ([`auto-setup.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/setup/auto-setup.ts)).

Setup finds or creates the knowledge base, imports the Lore ontology ([`lore-ontology.ttl`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/lore-ontology.ttl)), binds Lore's kind words to its classes, and records the base in `settings.utopia.kb_id` and `lore.utopia_bases`. Setting `kb_id` is what turns the mirror on for that repository. Before each push, lore-api compares `settings.utopia.ontology_version` with `LORE_ONTOLOGY_VERSION` and imports the ontology again when the base is behind ([`repo-mirror.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/repo-mirror.ts)).

### Who can read a base

Every base Lore creates is `restricted`: only the people on its member list can read it. Utopia shows an `open` base to everyone in the workspace, and anyone who signs in joins the oldest workspace, so keep a workspace for Lore alone.

- Setup refuses an open base with a 409 `utopia_base_open` and records nothing.
- Setup never uses the workspace's default base, which Utopia keeps open. In an empty workspace it first creates an empty base named `Workspace default (kept empty by Lore)` to take that place.
- The Lore person has to be an admin of the workspace and on the member list of every base Lore reads. It is on the list of each base it created. A base a person set up through the setup route needs the Lore person added by hand, or Lore's reads of it find nothing.

At start-up lore-api logs one `[utopia] <name> (<kb>)` line for each of its bases that is open, is the workspace default, or that its token cannot see. `POST /api/utopia/bases/restrict` restricts the open ones in place and keeps their sources and documents. It takes a Utopia session token of an admin of the bases and the Lore person's email, accepts only a service token, and leaves open any base whose member list lacks the Lore person. The details are FR5.6 to FR5.10 of the spec.

### Sources

Setup creates no sources. Each source is created the first time something of its kind is pushed ([`kind-source.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/kind-source.ts)). An `api` source takes whole documents, and Utopia extracts facts from them. A `statements` source takes entities and relations that Lore builds itself.

| Source | Type | Extracts facts | Holds | Item ids |
| --- | --- | --- | --- | --- |
| `docs` | api | yes | every spec, ADR and other markdown document, whole, led by its path, repository, kind and status | `doc:<path>` |
| `test-coverage` | statements | n/a | spec statements with their `validated_by`, `implemented_by` and `decided_by` links, tests with their outcome and what they `covers`, code definitions and their relations, and the names and links of commits, issues, pull requests, tags and releases | `stmt:<path>#s:<key>`, `test:<path>#<hash>`, `test:<path>#<hash>.lines`, `code:<path>` and others |
| `commits` | api | only with `history_extract` | each default-branch commit: author, date, parents, pull request, issues, files changed, message | `commit:<sha>` |
| `issues` | api | only with `history_extract` | each issue: state, author, labels, dates, body | `issue:<n>` |
| `pull-requests` | api | only with `history_extract` | each pull request, in the same shape | `pull:<n>` |
| `releases` | api | only with `history_extract` | each tag and published release, with its notes | `tag:<name>`, `release:<tag>` |
| `memories` | api | yes | each memory: key, then value | `memory:<agent>/<key>` |
| `episodes` | api | yes | each episode | `episode:<id>` |

A statement's `<key>` is its label, such as `fr7_13` for FR7.13 (dots become underscores), or a short hash of its words when it has no label ([`names.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/utopia/names.ts)). An older item numbered by position, such as `stmt:<path>#0003`, is replaced by the backfill.

The `commits` source is stored under the kind `git-history`. Memory sources have their own table, `lore.utopia_memory_sources`, because a memory with no repository goes to the org's `<org>/memory` base.

Commits, issues, pull requests and releases are each pushed twice. The text goes to their own source, and a small skeleton of exact names and relations (who wrote it, what it closes, which commit a tag points to) goes to `test-coverage`. That is how a question about a spec statement can reach the pull request that implemented it.

Code is linked and never copied. A code item names a file's definitions and how they relate, with no source text.

## When each kind is pushed

### Specs, ADRs and code

The `graph` job of `lore-ingest.yml` runs on a push to the default branch that touches `CLAUDE.md`, `AGENTS.md`, `adrs/**`, `runbooks/**`, `specs/**`, `teams/**` or `.specify/**`, and on a manual dispatch. It runs the `lore-code-trace` binary, which diffs the checkout against the last commit Lore ingested and posts the changed specs, ADRs and code files to `POST /api/repos/:owner/:repo/ingest`. The post names that last commit as `base_commit`. If another ingest moved it in the meantime, lore-api answers 409 and the binary diffs again.

lore-api writes the graph first, then mirrors:

- For each spec or ADR, [`mirrorDocument`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/utopia/docs/mirror-document.ts) pushes the whole file to `docs` and its statements to `test-coverage`.
- For each code file, [`mirrorCodeFiles`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/utopia/test-coverage/mirror-code.ts) pushes its definitions and relations to `test-coverage`.
- A deleted file has its items tombstoned (see [How removed items leave Utopia](#how-removed-items-leave-utopia)).

```text
lore-ingest.yml ── POST /ingest (base_commit, changed files) ──▶ lore-api
lore-api: base_commit differs from the stored commit ──▶ 409, the binary diffs again
lore-api: base_commit matches
  1. projects the files into the graph
  2. pushes documents and statements ──────────────────────────▶ Utopia
  3. tombstones removed items, then runs the cleanup ──────────▶ Utopia
  4. records the pushed item ids in Postgres
  5. answers 200
```

### Other markdown

The `ingest` job of the same workflow posts the changed files to `POST /api/ingest`. Each markdown file among them goes whole to the `docs` source ([`ingested-doc-mirror.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/docs/ingested-doc-mirror.ts)). Markdown outside the workflow's paths, such as `docs/**` or a `README.md`, reaches Utopia in the weekly backfill, which mirrors every markdown file at the head of the default branch.

### Tests

`lore-tests.yml` runs on every push to the default branch (the affected tests only), in full every Sunday at 03:00 UTC, and on dispatch. It runs `lore-code-trace --post`, which sends a test report to the same ingest route. [`mirrorTestReport`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/utopia/test-coverage/mirror-test-report.ts) pushes each test file's tests to `test-coverage`.

- A test item is keyed on its anchor hash, carries the outcome passed or failed, and marks each spec statement it names as `validated_by` or `violated_by` it.
- Covered line ranges are turned into the code definitions they fall in, so a test `covers` a definition. The test's own item names no line, so an edit that only moves lines leaves it unchanged.
- The lines travel in an item of their own, `<test item id>.lines`, pushed after the test's items. It holds where the test stands in its file, when the runner knows, and the ranges it ran in each covered file ([`test-lines.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/utopia/test-coverage/test-lines.ts)). Only this small item is pushed again when lines move.
- A report from any other branch goes to the branch overlay in the graph and is not mirrored.

### Commits

GitHub's `push` webhook becomes a `github.push` event. The stations service handles it ([`repo-handlers.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/events/repo-handlers.ts)) by posting to `POST /api/repos/:owner/:repo/utopia/commits`. lore-api ignores every branch but the default one, reads up to 200 commits above the cursor `settings.utopia.commits_head`, and pushes them oldest first ([`utopia-commits.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/git-history/utopia-commits.ts)). The cursor moves after each commit that landed, and the walk stops at the first one that failed, so the next push starts there.

### Issues and pull requests

The `issues` and `pull_request` webhooks with the action `opened`, `edited`, `closed`, `reopened`, `labeled` or `unlabeled` become `github.tracker.changed`. The stations service posts to `POST /api/repos/:owner/:repo/utopia/tracker`, and lore-api pushes up to 200 entries updated since the cursor `settings.utopia.tracker_since` ([`utopia-tracker.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/github/utopia-tracker.ts)).

### Tags and releases

A published or edited release, or a new tag, becomes `github.release.changed`. The stations service posts to `POST /api/repos/:owner/:repo/utopia/releases`. There is no cursor: lore-api sends every tag and release each time, and Utopia answers `unchanged` for the ones it already holds ([`utopia-releases.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/github/utopia-releases.ts)).

### Memories and episodes

A write or delete through `POST /api/memory`, and every episode stored by `POST /api/episode` or `POST /api/session-summary`, starts a push in the background after the write returns ([`write-effects.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/transport/routes/memory/write-effects.ts)). It goes to the repository's base when the memory names an onboarded repository, and to `<org>/memory` otherwise ([`utopia-memory-base.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/memory/utopia-memory-base.ts)). Memories that expire or are evicted by the stations sweeps reach Utopia through the memory walk in the weekly backfill.

## How removed items leave Utopia

Utopia keeps the facts it extracted from an item after the item is tombstoned: a tombstone only marks the item missing. So Lore removes things in two steps.

1. Lore keeps the ids it last pushed for each document, test file and code file in `lore.utopia_pushed_items`. On the next push it compares, and sends a tombstone for every id that is gone.
2. It then calls `POST /kbs/{kb}/sources/{source}/missing/cleanup` with `UTOPIA_TOKEN`, which deletes the missing items and their facts.

The ledger moves forward only when every push landed. If a push fails, the next one sends the same tombstones again.

## The weekly backfill

The backfill catches up whatever an event missed. `POST /api/repos/:owner/:repo/utopia/backfill` (admin scope) runs, in this order ([`utopia-backfill.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/utopia-backfill.ts)):

1. every document at the head of the default branch, pushing again only the text of documents whose statements are already in the ledger
2. the commit walk
3. the issue and pull request walk
4. tags and releases
5. the repository's memories and episodes

The stations sweep `utopia-backfill-tick` posts it for every onboarded repository and every active repository with a Utopia knowledge base, Sundays at 02:30 UTC (see [Scheduled jobs](/lore/contribute/scheduled-jobs/)).

| What happens | Effect |
| --- | --- |
| onboarding is incomplete and no base is configured | the repository is skipped and logged |
| the last complete backfill is more than eight days old, or was never recorded | the repository is named in the log |
| every walk of a backfill reports no failure | its completion is recorded |
| lore-api answers 409 (the repository cannot be set up) | that repository is skipped |
| lore-api answers 503 (no Utopia configured) | the sweep stops |

The sweep works one repository at a time and waits up to 30 minutes for each answer. Its delivery is held for 12 hours so the bus does not hand it out again while it runs. After the repositories it walks the org memory base through `POST /api/utopia/memory`.

To run the same sweep by hand, call `POST /api/stations/utopia-backfill-tick` on the stations service, as [Scheduled jobs](/lore/contribute/scheduled-jobs/#run-a-sweep-by-hand) shows. To backfill the repositories a Lore admin can reach, run [`scripts/infra/utopia-backfill.sh`](https://github.com/re-cinq/lore/blob/main/scripts/infra/utopia-backfill.sh) with `LORE_API_URL` and `LORE_ADMIN_TOKEN`, a Lore token with `admin` scope. To make the commit and tracker walks start from the beginning, call `POST /api/repos/:owner/:repo/utopia/reset`, which clears both cursors.

## History extraction

Utopia extracts facts from every document pushed to an `api` source, and extraction costs model calls. It is off for the history sources (`commits`, `issues`, `pull-requests`, `releases`), which are created with `extract: false`. Their skeleton in `test-coverage` still carries the exact names and links.

A repository turns it on with `settings.utopia.history_extract: true`. The next ingest or walk for that repository switches extraction on for those sources, asks Utopia to extract them again, and records `history_extract_applied` so it happens once.

## Who reads Utopia

| Reader | What it reads |
| --- | --- |
| Context assembly (`lore_assemble_context`) | specs, docs and ADRs from `docs`, code and coupling from `test-coverage`, history from `commits`, and memories and episodes ([`context-assembly-utopia.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/knowledge/context-assembly-utopia.ts)) |
| `GET /api/search-context` (`lore_search_context`) | one passage per document from `docs` ([`search-context.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/transport/routes/context/search-context.ts)) |
| Memory search (`lore_search_memory`) | the `memories` and `episodes` sources of the repository's base and of `<org>/memory` |
| Ticket search (`lore_search_tickets`) | the `issues` source, with each issue's state read again from GitHub ([`ticket-search.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/transport/routes/tickets/ticket-search.ts)) |

Every read uses `UTOPIA_TOKEN` ([`utopia-reads.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/utopia/utopia-reads.ts)). The MCP tools take a `backend` parameter (`utopia`, `lore` or `both`). When a request names none, the store is chosen in this order ([`knowledge-backend.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/knowledge-backend.ts)):

1. the repository's `settings.knowledge_layer` (`lore` or `utopia`)
2. the install's `LORE_KNOWLEDGE_LAYER`, set by the lore-api chart value `knowledgeLayer`
3. the repository's older `settings.context_backend`
4. Utopia where lore-api has a reader (`UTOPIA_API_URL` and `UTOPIA_TOKEN`), and Lore's own store where it has none

A named layer answers the project's trace reads too, so its trace and its context read one store. With no layer named, trace reads follow `LORE_TRACE_BACKEND` (`lore` when unset).

The note `<source>: no Utopia reader yet` appears in an answer only where Lore has no reader to ask: `UTOPIA_API_URL` or `UTOPIA_TOKEN` is unset, the repository has no knowledge base, or no base holds a memory source yet. With a reader configured, `lore_search_context` and `lore_search_memory` fail when Utopia cannot be reached or `UTOPIA_TOKEN` has expired. That holds under `backend=both` too: the Lore half is not returned alone.

## When a push fails

A failed push never fails the ingest. The graph is what the checks read, and Utopia holds a copy. Every mirror call goes through [`mirrorQuietly`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/mirror-quietly.ts), which logs one line and counts it:

```text
[utopia-mirror] <owner/repo> <path>: <error>
```

The counter is `lore_utopia_mirror_failures_total`, labelled by `repo`, on lore-api's metrics port. Lore ships no alert on it.

These all end the same way, logged and counted, with the ingest still answering 200:

- a push Utopia refused, that timed out, or that Utopia answered `duplicate`
- a failed automatic setup
- a source that could not be created because `UTOPIA_TOKEN` is missing
- a cleanup sweep that could not run
- an expired `UTOPIA_TOKEN`

A failed ontology upgrade or extraction switch is also logged and counted, and the push goes ahead. The next ingest tries the step again.

The walk routes and the backfill do report errors: 503 with no Utopia configured, 404 for a repository Lore does not hold, and 409 when the repository has no base and cannot be set up.

## Measuring the observed marker latency of a push

A pushed statement is readable by its id at once, but it shows in Utopia's graph reads only after Utopia's queue applied it. With `lore-api.utopia.lagProbeEnabled: true` lore-api measures the observed marker latency: once a default-branch post of `lore-ingest.yml` or `lore-tests.yml` is mirrored with no failed push, it pushes one probe marker to the repository's `test-coverage` source and reads it back through the graph every 15 seconds. A doc delta is mirrored before the ingest route answers, so its probe starts there; a test report is mirrored later by the coverage mirror worker, so its probe starts once the worker pushed the report's last part. Both are timed from when the post reached lore-api.

The observed marker latency is not the time until the post's own items show, and no bound for it in either direction. The marker is read every 15 seconds, so the value can lie above when it became readable. Utopia claims jobs by priority and then by when they are due, from several workers at once, and a failed job waits for a retry, so the marker can show before an item of the post that is still being extracted or waits for its retry. A spec or ADR document is extracted with the model at a lower priority than a pushed statement, so for `lore-ingest` the gap can be large. Use it to see that Utopia's queue moves and how its wait changes over time; do not read it as the time a change takes to show ([`lag-probe.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/utopia/lag-probe/lag-probe.ts), FR11.14 of [the spec](https://github.com/re-cinq/lore/blob/main/specs/utopia-graph-mirror/spec.md)).

| Metric | Says |
| --- | --- |
| `lore_utopia_marker_read_lag_seconds` | Seconds from the post to the poll whose graph read showed its probe marker, by repo and trigger; the observed marker latency |
| `lore_utopia_marker_pending_seconds` | Age of the probe a repo still waits for; it climbs during a stall |
| `lore_utopia_marker_probes_total` | Probes by result: `shown`, `skipped`, `expired`, `failed` |
| `lore_trace_reads_total` | Trace reads the Utopia adapter answered (`ok`) or failed (`error`) |
| `lore_trace_comparisons_total`, `lore_trace_differences_total` | Under `LORE_TRACE_BACKEND=both`: the compared reads by outcome, and their differences |

The last row of the Grafana dashboard `Lore · Utopia` shows them. A repository has one probe at a time, so a stall is one long sample rather than many: read the pending gauge beside the histogram. Each probe leaves one fact on the probe statement, so turn the switch off again after a measurement. Lore never tombstones the probe item, so the sweep of missing items (`missing/cleanup`) does not delete it. Its `probed_at` phrase is new to Utopia's aligner: the aligner may leave it unbound, put it on the alignment queue or propose an implication rule for it, and a proposed rule waits for a person to approve it.

## Limits

- The weekly backfill does not cover tests and code. They have their own route, `POST /api/repos/:owner/:repo/utopia/backfill/coverage` (admin scope, no body), which nothing runs on a schedule. It pushes a code item for every source file at the head of the default branch and the tests of the branch's newest stored report. Those tests carry their outcomes and no covered lines, so they cover nothing until CI reports them again. A file whose item the ledger already holds is skipped. Without that route, code that missed its push reaches Utopia on the next `lore-ingest.yml` run, and tests on the next `lore-tests.yml` run, at the latest the full run on Sunday.
- A commit that changes only code does not start `lore-ingest.yml`. Its code links reach Utopia with the next push that touches a doc path, or with a manual dispatch of the workflow.
- Setting `history_extract` back to false does not switch extraction off again on sources it was turned on for.
- The guards that keep one setup and one walk per repository at a time are held in memory, per process. Across lore-api replicas, setup finds the base by name, so a repository still ends up with one base.
- A repository that is another repository's public mirror does no work in Lore: its events are dropped ([`mirror-drop.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/events/mirror-drop.ts)), so only the private repository is mirrored.

## Where the code lives

| Part | Path |
| --- | --- |
| HTTP client, source requests, reads | [`libs/shared/src/outbound/utopia/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/outbound/utopia) |
| Item and statement shapes, names, document text | [`libs/shared/src/domain/utopia/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/domain/utopia) |
| Ontology and kind words | [`lore-ontology.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/lore-ontology.ts), [`lore-ontology.ttl`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/domain/lore-ontology.ttl) |
| Pushing, ledger, cursor walks | [`libs/shared/src/work/utopia/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/work/utopia) |
| Setup, restricted bases, sources, mirrors, backfill | [`apps/lore-api/src/work/utopia/`](https://github.com/re-cinq/lore/tree/main/apps/lore-api/src/work/utopia) |
| Utopia routes | [`apps/lore-api/src/transport/routes/repos/utopia/`](https://github.com/re-cinq/lore/tree/main/apps/lore-api/src/transport/routes/repos/utopia) |
| Ingest route that starts the doc, code and test mirrors | [`apps/lore-api/src/transport/routes/ingest/`](https://github.com/re-cinq/lore/tree/main/apps/lore-api/src/transport/routes/ingest) |
| Webhook handlers and the weekly sweep | [`repo-handlers.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/events/repo-handlers.ts), [`utopia-backfill-tick/`](https://github.com/re-cinq/lore/tree/main/apps/stations/src/work/utopia-backfill-tick) |
| CI workflows | [`lore-ingest.yml`](https://github.com/re-cinq/lore/blob/main/.github/workflows/lore-ingest.yml), [`lore-tests.yml`](https://github.com/re-cinq/lore/blob/main/.github/workflows/lore-tests.yml) |
| Context assembly's Utopia reader | [`libs/shared/src/outbound/project/knowledge/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/outbound/project/knowledge) |
