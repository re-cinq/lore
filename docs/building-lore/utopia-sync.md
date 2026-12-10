# How Lore syncs with Utopia

Lore copies what it ingests into Utopia, a knowledge base that runs beside it. Each onboarded repository gets its own knowledge base there, and lore-api pushes the repository's specs, ADRs, tests, code links, commits, issues, pull requests, releases and memories into it. Agents then read it back. When a request names no store, `lore_assemble_context`, `lore_search_context` and `lore_search_memory` read the store the repository's `settings.knowledge_layer` names, else the install's `LORE_KNOWLEDGE_LAYER`, else the repository's `settings.context_backend`, else Utopia where lore-api has a Utopia reader and Lore's own store where it has none ([`resolveBackend`](../../libs/shared/src/domain/knowledge-backend.ts)).

This page explains how lore-api reaches Utopia, which event pushes which kind of data, and what happens when a push fails. The reasons behind the design are in [ADR-052](../../adrs/ADR-052-code-to-spec-graph-mirrored-in-utopia.md), and the testable requirements are in [the utopia-graph-mirror spec](../../specs/utopia-graph-mirror/spec.md).

If you changed something and want to know when Utopia sees it, start with this table.

| You changed | It reaches Utopia | Run by |
| --- | --- | --- |
| A spec or ADR on the default branch | When `lore-ingest.yml` runs on that push | CI, then lore-api |
| Code on the default branch | On the next run of `lore-ingest.yml`, whose diff covers every commit since the last one Lore ingested | CI, then lore-api |
| `CLAUDE.md`, `AGENTS.md`, `runbooks/**`, `teams/**` | When `lore-ingest.yml` runs on that push | CI, then lore-api |
| A test, or its outcome | When `lore-tests.yml` runs on a push to the default branch, and in full every Sunday at 03:00 UTC | CI, then lore-api |
| A commit on the default branch | On GitHub's `push` webhook | stations, then lore-api |
| An issue or pull request | On GitHub's `issues` or `pull_request` webhook | stations, then lore-api |
| A tag or release | On GitHub's `release` or tag `create` webhook | stations, then lore-api |
| A memory or episode | As soon as it is written | lore-api |
| Anything above that was missed | Every Sunday at 02:30 UTC, in the weekly backfill | stations, then lore-api |

Only lore-api talks to Utopia. The stations service and CI never call it directly. They post to lore-api, which does the push.

## Contents

- [How lore-api connects](#how-lore-api-connects)
- [One knowledge base per repository, one source per kind](#one-knowledge-base-per-repository-one-source-per-kind)
- [When each kind is pushed](#when-each-kind-is-pushed)
- [How removed items leave Utopia](#how-removed-items-leave-utopia)
- [The weekly backfill](#the-weekly-backfill)
- [History extraction](#history-extraction)
- [Who reads Utopia](#who-reads-utopia)
- [When a push fails](#when-a-push-fails)
- [Limits](#limits)
- [Where the code lives](#where-the-code-lives)

## How lore-api connects

Three environment variables on lore-api decide what it can do.

| Variable | Effect when set |
| --- | --- |
| `UTOPIA_API_URL` | Turns the mirror on. Without it every mirror call is skipped and ingest works as before ([`utopiaConfigured`](../../libs/shared/src/outbound/utopia/utopia-client.ts)). |
| `UTOPIA_TOKEN` | A Utopia write token (`utp_pat_...`) of the Lore person. It is used for every read, for creating sources, and for the cleanup sweep. |
| `UTOPIA_WORKSPACE_ID` | The Utopia workspace new knowledge bases are created in. With `UTOPIA_API_URL` and `UTOPIA_TOKEN` it lets lore-api set a repository up without a person ([`utopiaAutoSetupConfigured`](../../libs/shared/src/outbound/utopia/utopia-client.ts)). |

The lore-api chart sets them from its `utopia` block.

```yaml
utopia:
  enabled: true        # sets UTOPIA_API_URL
  apiUrl: http://utopia.utopia.svc.cluster.local
  workspaceId: "<workspace id>"
  tokenSecret: utopia-token   # a Secret with key `token`, sets UTOPIA_TOKEN
```

On the internal cluster the `utopia-token` Secret comes from the Secret Manager entry `lore-utopia-lore-api-token`. How to mint and rotate it is in [Managing secrets](../managing-secrets.md).

Lore uses two kinds of credential. Each source has its own push key, returned by Utopia when the source is created and stored in `lore.utopia_kind_sources` or `lore.utopia_memory_sources`. A push key can only push to its source. `UTOPIA_TOKEN` does everything else. Push keys are never stored in repository settings, because read routes serve settings.

The client in [`utopia-client.ts`](../../libs/shared/src/outbound/utopia/utopia-client.ts) calls `${UTOPIA_API_URL}/api/v1` with a bearer token. It behaves the same way for every call.

- A call times out after 30 seconds. Ontology imports, cleanup sweeps and re-extraction wait 5 minutes.
- A 429 or 5xx answer is retried once, 500 ms later. Any other error fails the call.
- Items are pushed 4 at a time ([`push-items.ts`](../../libs/shared/src/work/utopia/push-items.ts)).
- An item holds at most 200 statements and 60 KiB, because Utopia refuses a body over 64 KiB. Bigger documents are split ([`statements.ts`](../../libs/shared/src/domain/utopia/statements.ts)).
- Utopia answers each item `created`, `updated`, `unchanged` or `duplicate`. Lore counts `duplicate` as a failure.

## One knowledge base per repository, one source per kind

A repository's knowledge base is named `owner/repo`. Lore finds it in one of two ways.

- An admin calls `POST /api/repos/:owner/:repo/utopia/setup` with their own Utopia session token and workspace id. The token is used once and not stored.
- With `UTOPIA_TOKEN` and `UTOPIA_WORKSPACE_ID` set, the first push for a repository runs the same setup by itself ([`auto-setup.ts`](../../apps/lore-api/src/work/utopia/setup/auto-setup.ts)).

Setup finds or creates the knowledge base, imports the Lore ontology ([`lore-ontology.ttl`](../../libs/shared/src/domain/lore-ontology.ttl)), binds Lore's kind words to its classes, and records the base in `settings.utopia.kb_id` and `lore.utopia_bases`. Setting `kb_id` is what turns the mirror on for that repository. Before each push, lore-api compares `settings.utopia.ontology_version` with `LORE_ONTOLOGY_VERSION` and imports the ontology again when the base is behind ([`repo-mirror.ts`](../../apps/lore-api/src/work/utopia/repo-mirror.ts)).

### Who can read a base

Every base Lore creates is `restricted`, so only the people on its member list can read it. Utopia shows an `open` base to everyone in the workspace, and anyone who signs in joins the oldest workspace, so keep a workspace for Lore alone. Setup refuses an open base with a 409 `utopia_base_open` and records nothing. It also never uses the workspace's default base, which Utopia keeps open for good. In an empty workspace it first creates an empty base named `Workspace default (kept empty by Lore)` to take that place.

The Lore person (the owner of `UTOPIA_TOKEN`) has to be an admin of the workspace and on the member list of every base Lore reads. It is on the list of each base it created. A base a person set up through the setup route needs the Lore person added by hand, or Lore's reads of it find nothing.

At start-up lore-api logs one `[utopia] <name> (<kb>)` line for each of its bases that is open, is the workspace default, or that its token cannot see. `POST /api/utopia/bases/restrict` restricts the open ones in place, keeping their sources and documents. It takes a Utopia session token of an admin of the bases and the Lore person's email, accepts only a service token such as `LORE_INGEST_TOKEN`, and leaves open any base whose member list lacks the Lore person. The details are FR5.6 to FR5.10 of [the spec](../../specs/utopia-graph-mirror/spec.md).

### Sources

Setup creates no sources. Each source is created on the first push of its kind ([`kind-source.ts`](../../apps/lore-api/src/work/utopia/kind-source.ts)). An `api` source takes whole documents and Utopia extracts facts from them. A `statements` source takes structured entities and relations that Lore builds itself.

| Source | Type | Extracts facts | Holds | Item ids |
| --- | --- | --- | --- | --- |
| `docs` | api | yes | Every spec, ADR and other markdown document, whole, led by its path, repository, kind and status | `doc:<path>` |
| `test-coverage` | statements | n/a | Spec statements with their `validated_by`, `implemented_by` and `decided_by` links; tests with their outcome and what they `covers`; code definitions and their relations; the names and links of commits, issues, pull requests, tags and releases | `stmt:<path>#s:<key>`, `test:<path>#<hash>`, `test:<path>#<hash>.lines`, `code:<path>` and others |
| `commits` | api | only with `history_extract` | Each default-branch commit: author, date, parents, pull request, issues, files changed, message | `commit:<sha>` |
| `issues` | api | only with `history_extract` | Each issue: state, author, labels, dates, body | `issue:<n>` |
| `pull-requests` | api | only with `history_extract` | Each pull request, in the same shape | `pull:<n>` |
| `releases` | api | only with `history_extract` | Each tag and published release, with its notes | `tag:<name>`, `release:<tag>` |
| `memories` | api | yes | Each memory: key, then value | `memory:<agent>/<key>` |
| `episodes` | api | yes | Each episode | `episode:<id>` |

A statement's `<key>` is its label, such as `fr7_13` for FR7.13 (dots become underscores), or a hash of its words when it has no label ([`names.ts`](../../libs/shared/src/domain/utopia/names.ts)). Items pushed before 2026-11-26 were numbered by position, `stmt:<path>#0003`. The backfill replaces that form.

The `commits` source is stored under the kind `git-history`. Memory sources live in their own table, `lore.utopia_memory_sources`, because a memory with no repository goes to the org's `<org>/memory` base.

Commits, issues, pull requests and releases are each pushed twice. The text goes to their own source, and a small skeleton of exact names and relations (who wrote it, what it closes, which commit a tag points to) goes to `test-coverage`. That is how a question about a spec statement can reach the pull request that implemented it.

Code is linked and never copied. A code item names a file's definitions and how they relate, with no source text.

## When each kind is pushed

### Specs, ADRs and code

The `graph` job of `lore-ingest.yml` runs on a push to the default branch that touches `CLAUDE.md`, `AGENTS.md`, `adrs/**`, `runbooks/**`, `specs/**`, `teams/**` or `.specify/**`, and on a manual dispatch. It runs `lore-code-trace docs --post`, which diffs the checkout against the last commit Lore ingested and posts the changed specs, ADRs and code files to `POST /api/repos/:owner/:repo/ingest`. The post names that last commit as `base_commit`. If another ingest moved it in the meantime, lore-api answers 409 and the binary diffs again.

lore-api writes the graph first, then mirrors.

- For each spec or ADR, [`mirrorDocument`](../../libs/shared/src/work/utopia/docs/mirror-document.ts) pushes the whole file to `docs` and its statements to `test-coverage`.
- For each code file, [`mirrorCodeFiles`](../../libs/shared/src/work/utopia/test-coverage/mirror-code.ts) pushes its definitions and relations to `test-coverage`.
- A deleted file has its items tombstoned (see [How removed items leave Utopia](#how-removed-items-leave-utopia)).

```mermaid
sequenceDiagram
    participant CI as lore-ingest.yml
    participant API as lore-api
    participant DB as Postgres
    participant U as Utopia
    CI->>API: POST /api/repos/o/r/ingest (base_commit, changed files)
    API->>DB: compare base_commit with the stored commit
    alt another ingest moved it
        API-->>CI: 409, diff again
    else matches
        API->>API: project files into the graph
        API->>U: push docs and statements
        API->>U: tombstone removed items, then cleanup
        API->>DB: record pushed item ids
        API-->>CI: 200
    end
```

### Other markdown

The `ingest` job of the same workflow posts the changed files to `POST /api/ingest`. Each markdown file among them goes whole to the `docs` source ([`ingestedDocMirror`](../../apps/lore-api/src/work/utopia/docs/ingested-doc-mirror.ts)). Markdown outside the workflow's paths, such as `docs/**` or a `README.md`, reaches Utopia in the weekly backfill, which mirrors every markdown file at the head of the default branch.

### Tests

`lore-tests.yml` runs on every push to the default branch (the affected tests only), in full every Sunday at 03:00 UTC, and on dispatch. It runs `lore-code-trace --post`, which sends a `test-report` to the same ingest route. [`mirrorTestReport`](../../libs/shared/src/work/utopia/test-coverage/mirror-test-report.ts) pushes each test file's tests to `test-coverage`.

- A test item is keyed on its anchor hash, carries `outcome` passed or failed, and marks each spec statement it names as `validated_by` or `violated_by` it.
- Covered line ranges are turned into the code definitions they fall in, so a test `covers` a definition. The test's own item names no line, so an edit that only moves lines leaves it unchanged.
- The lines travel in an item of their own, `<test item id>.lines`, pushed after the test's items. It holds where the test stands in its file, when the runner knows, and the ranges it ran in each covered file ([`test-lines.ts`](../../libs/shared/src/domain/utopia/test-coverage/test-lines.ts)). Only this small item is pushed again when lines move.
- A report from any other branch goes to the branch overlay in the graph and is not mirrored.

### Commits

GitHub's `push` webhook becomes a `github.push` event. The stations service handles it ([`repo-handlers.ts`](../../apps/stations/src/events/repo-handlers.ts)) by posting to `POST /api/repos/:owner/:repo/utopia/commits`. lore-api ignores any branch but the default one, reads up to 200 commits above the cursor `settings.utopia.commits_head`, and pushes them oldest first ([`utopia-commits.ts`](../../apps/lore-api/src/work/utopia/git-history/utopia-commits.ts)). The cursor moves after each commit that landed, and the walk stops at the first one that failed, so the next push starts from there.

### Issues and pull requests

The `issues` and `pull_request` webhooks (opened, edited, closed, reopened, labeled, unlabeled) become `github.tracker.changed`. The stations service posts to `POST /api/repos/:owner/:repo/utopia/tracker`, and lore-api pushes up to 200 entries updated since the cursor `settings.utopia.tracker_since` ([`utopia-tracker.ts`](../../apps/lore-api/src/work/utopia/github/utopia-tracker.ts)).

### Tags and releases

A published or edited release, or a new tag, becomes `github.release.changed`. The stations service posts to `POST /api/repos/:owner/:repo/utopia/releases`. There is no cursor. lore-api sends every tag and release each time, and Utopia answers `unchanged` for the ones it already holds ([`utopia-releases.ts`](../../apps/lore-api/src/work/utopia/github/utopia-releases.ts)).

### Memories and episodes

A write or delete through `POST /api/memory`, and every episode stored by `POST /api/episode` or `POST /api/session-summary`, schedules a push in the background after the write returns ([`write-effects.ts`](../../apps/lore-api/src/transport/routes/memory/write-effects.ts)). It goes to the repository's base when the memory names an onboarded repository, and to `<org>/memory` otherwise ([`utopia-memory-base.ts`](../../apps/lore-api/src/work/utopia/memory/utopia-memory-base.ts)). Memories that expire or are evicted by the stations sweeps reach Utopia through the memory walk in the weekly backfill.

## How removed items leave Utopia

Utopia keeps the facts it extracted from an item even after the item is tombstoned. A tombstone only marks the item missing. So Lore removes things in two steps.

1. Lore keeps the ids it last pushed for each document, test file and code file in `lore.utopia_pushed_items`. On the next push it compares, and sends a tombstone for every id that is gone.
2. It then calls `POST /kbs/{kb}/sources/{source}/missing/cleanup` with `UTOPIA_TOKEN`, which deletes the missing items and their facts.

The ledger moves forward only when every push landed. If a push fails, the next one sends the same tombstones again.

## The weekly backfill

The backfill catches up whatever an event missed. `POST /api/repos/:owner/:repo/utopia/backfill` (admin scope) runs, in this order ([`utopia-backfill.ts`](../../apps/lore-api/src/work/utopia/utopia-backfill.ts)):

1. every document at the head of the default branch, re-pushing only the text of documents whose statements are already in the ledger,
2. the commit walk,
3. the issue and pull request walk,
4. tags and releases,
5. the repository's memories and episodes.

The stations sweep `utopia-backfill-tick` posts it for every onboarded repository and every active repository with a configured Utopia knowledge base, Sundays at 02:30 UTC (`30 2 * * 0`). It logs repositories it skips because onboarding is incomplete and no base is configured. It also names repositories whose last complete backfill was more than eight days ago or has never been recorded. A successful backfill records its completion after all of its walks report no failures. It works one repository at a time and waits up to 30 minutes for each answer. A 409 (the repository cannot be set up) skips that repository, and a 503 (no Utopia configured) stops the sweep. Its delivery is held for 12 hours so the bus does not hand it out again while it runs. After the repositories it walks the org memory base through `POST /api/utopia/memory`.

To run the same sweep by hand, call `POST /api/stations/utopia-backfill-tick` on the stations service with its `LORE_STATION_TOKEN`, as described in [Scheduled jobs](scheduled-jobs.md). To backfill the repositories visible to a Lore admin token, use [`scripts/infra/utopia-backfill.sh`](../../scripts/infra/utopia-backfill.sh) with `LORE_ADMIN_TOKEN` set to a Lore-issued token with `admin` scope and admin access to the repositories. The shared `LORE_INGEST_TOKEN` answers 401 after withdrawal. To make the commit and tracker walks start from the beginning, call `POST /api/repos/:owner/:repo/utopia/reset`, which clears both cursors.

## History extraction

Utopia extracts facts from every document pushed to an `api` source, and extraction costs model calls. By default it is off for the history sources (`commits`, `issues`, `pull-requests`, `releases`), which are created with `extract: false`. Their skeleton in `test-coverage` still carries the exact names and links.

A repository turns it on with `settings.utopia.history_extract: true`. The next ingest or walk for that repository switches extraction on for those sources, asks Utopia to re-extract them, and records `history_extract_applied` so it happens once.

## Who reads Utopia

| Reader | What it reads |
| --- | --- |
| Context assembly (`lore_assemble_context`) | Specs and docs from `docs`, ADRs from `docs`, code and coupling from `test-coverage`, history from `commits`, and memories and episodes ([`context-assembly-utopia.ts`](../../libs/shared/src/outbound/project/knowledge/context-assembly-utopia.ts)) |
| `GET /api/search-context` (`lore_search_context`) | One passage per document from `docs` ([`search-context.ts`](../../apps/lore-api/src/transport/routes/context/search-context.ts)) |
| Memory search (`lore_search_memory`) | The `memories` and `episodes` sources of the repository base and `<org>/memory` |
| Ticket search (`lore_search_tickets`) | The `issues` source, with each issue's state read again from GitHub ([`ticket-search.ts`](../../apps/lore-api/src/transport/routes/tickets/ticket-search.ts)) |

Every read uses `UTOPIA_TOKEN` ([`utopia-reads.ts`](../../libs/shared/src/outbound/utopia/utopia-reads.ts)). The MCP tools take a `backend` parameter (`utopia`, `lore` or `both`), and a repository names its store in `settings.knowledge_layer` (`lore` or `utopia`; the older `settings.context_backend` still answers where neither the repository nor the install names a layer), the install in the lore-api chart value `knowledgeLayer` (`LORE_KNOWLEDGE_LAYER`). A named layer answers the project's trace reads too, so its trace and its context read one store. With none of these, trace reads follow `LORE_TRACE_BACKEND` (`lore` when unset), and context and search reads go to Utopia where lore-api has a reader (`UTOPIA_API_URL` and `UTOPIA_TOKEN`) and Lore's own store where it has none, so an install without Utopia answers from what it ingested. The note `<source>: no Utopia reader yet` appears in an answer only where Lore has no reader to ask: `UTOPIA_API_URL` or `UTOPIA_TOKEN` is unset, the repository has no knowledge base, or no base holds a memory source yet ([`searchBackend`](../../libs/shared/src/domain/knowledge-backend.ts)). With a reader configured, `lore_search_context` and `lore_search_memory` fail when Utopia cannot be reached or `UTOPIA_TOKEN` has expired. That holds under `backend=both` too: the Lore half is not returned alone.

## When a push fails

A failed push never fails the ingest. The graph is what the checks read, and Utopia holds a copy. Every mirror call is wrapped in [`mirrorQuietly`](../../apps/lore-api/src/work/utopia/mirror-quietly.ts), which logs one line and counts it.

```text
[utopia-mirror] <owner/repo> <path>: <error>
```

The counter is `lore_utopia_mirror_failures_total`, labelled by `repo`, on lore-api's metrics port. No alert or Grafana panel watches it.

These all end the same way, logged and counted, with the ingest still answering 200.

- A push Utopia refused, timed out, or answered `duplicate`
- A failed automatic setup
- A source that could not be created because `UTOPIA_TOKEN` is missing
- A cleanup sweep that could not run
- An expired `UTOPIA_TOKEN`

A failed ontology upgrade or extraction switch is also logged and counted, and the push goes ahead. The next ingest tries the step again.

The walk routes and the backfill do report errors: 503 with no Utopia configured, 404 for a repository Lore does not hold, and 409 when the repository has no base and cannot be set up.

## Limits

- The weekly backfill does not cover tests and code. They have a route of their own, `POST /api/repos/:owner/:repo/utopia/backfill/coverage` (admin scope, no body), which nothing runs on a schedule. It pushes a code item for every source file at the head of the default branch and the tests of the branch's newest stored report. Those tests carry their outcomes and no covered lines, so they cover nothing until CI reports them again. A file whose item the ledger already holds is skipped. Without that route, code that missed its push reaches Utopia on the next `lore-ingest.yml` run, and tests on the next `lore-tests.yml` run, at the latest the full run on Sunday.
- A commit that changes only code does not start `lore-ingest.yml`. Its code links reach Utopia with the next push that touches a doc path, or with a manual dispatch of the workflow.
- Setting `history_extract` back to false does not switch extraction off again on sources it was turned on for.
- The guards that keep one setup and one walk per repository at a time are held in memory, per process. Across lore-api replicas, setup finds the base by name, so a repository still ends up with one base.
- Events from the public mirror repository are dropped ([`mirror-drop.ts`](../../apps/stations/src/events/mirror-drop.ts)), so only the private repository is mirrored.

## Where the code lives

| Part | Path |
| --- | --- |
| HTTP client, source requests, reads | [`libs/shared/src/outbound/utopia/`](../../libs/shared/src/outbound/utopia/) |
| Item and statement shapes, names, document text | [`libs/shared/src/domain/utopia/`](../../libs/shared/src/domain/utopia/) |
| Ontology and kind words | [`libs/shared/src/domain/lore-ontology.ts`](../../libs/shared/src/domain/lore-ontology.ts), [`lore-ontology.ttl`](../../libs/shared/src/domain/lore-ontology.ttl) |
| Pushing, ledger, cursor walks | [`libs/shared/src/work/utopia/`](../../libs/shared/src/work/utopia/) |
| Setup, restricted bases, sources, mirrors, backfill in lore-api | [`apps/lore-api/src/work/utopia/`](../../apps/lore-api/src/work/utopia/) |
| Utopia routes | [`apps/lore-api/src/transport/routes/repos/utopia/`](../../apps/lore-api/src/transport/routes/repos/utopia/) |
| Ingest route that triggers doc, code and test mirrors | [`apps/lore-api/src/transport/routes/ingest/`](../../apps/lore-api/src/transport/routes/ingest/) |
| Webhook handlers and the weekly sweep | [`apps/stations/src/events/repo-handlers.ts`](../../apps/stations/src/events/repo-handlers.ts), [`apps/stations/src/work/utopia-backfill-tick/`](../../apps/stations/src/work/utopia-backfill-tick/) |
| CI workflows | [`lore-ingest.yml`](../../.github/workflows/lore-ingest.yml), [`lore-tests.yml`](../../.github/workflows/lore-tests.yml) |
| Context assembly's Utopia reader | [`libs/shared/src/outbound/project/knowledge/`](../../libs/shared/src/outbound/project/knowledge/) |
