# Feature Specification: DB-First Agent Catalog with Pull-Based Fan-Out

| Field   | Value                                          |
| ------- | ---------------------------------------------- |
| Feature | DB-First Agent Catalog with Pull-Based Fan-Out |
| Branch  | feat/catalog-db-seed-pull-sync                 |
| Status  | Retired                                        |
| Created | 2026-09-01                                     |
| Owner   | Platform Engineering                           |

The AgentDefinition/Station CRD catalog the ai-agent-subsystem resolves at dispatch gets one source of truth — `lore.agent_definitions`, whose org rows lore-api seeds from `libs/shared/src/agent-defaults/*.md` (specs/lore-agents FR27) — and one delivery mechanism: an append-only change log every registered cluster-agent tails with its own cursor and applies to its own cluster, replacing both the Helm catalog-seed hook (which could only reach the chart's own cluster) and the single-target HTTP push from lore-api (which never reached a satellite at all).

> **Retired on 2026-10-02.** The catalog is no longer delivered to any
> cluster: Lore's cluster agent, its sync loop and lore-api's two catalog
> routes are removed (see Retired mechanisms). The external floor reads its
> agent definitions from its pipeline files.

## Problem Statement

Two mechanisms populated the catalog CRDs and neither reached every
cluster. The Helm `catalog-seed` pre-upgrade hook applied a committed,
chart-templated seed to whatever single cluster the umbrella deploy
targeted; a `/agents` UI save wrote Postgres and then pushed a CRD pair
to the one `CLUSTER_AGENT_URL`. Satellites got org defaults only if
their standalone chart carried its own seed, and per-repo overrides
never. Worse, override CRDs were named by bare task-type name, so two
repos overriding the same task type silently replaced each other's live
recipe in a shared cluster.

## FR1 — The change log

- FR1.1 *(amended 2026-10-27; the log retired 2026-10-02, see Retired mechanisms; the table dropped 2026-10-31, migration 0122)*: Every `lore.agent_definitions` create and update writes the row and returns its columns in one SQL statement, and a delete removes the repo's project row, scoped to the repo. Until the log retired, the same statement also appended one row to the append-only `lore.catalog_events` log, so a definition could never exist without the event that fanned it out; migration 0102 dropped the table with the cluster agent that tailed it.
- FR1.2: The log is multi-reader and cursor-addressed: `listSince(cursor, limit)` returns only events past the cursor, ascending, capped at the batch limit.
- FR1.3: A snapshot read returns every current `(name, project_id)` definition together with the max event id at read time, cursor first, so an event appended mid-snapshot is re-applied by the first tail rather than skipped.
- FR1.4 *(added 2026-09-22, #1737)*: An org-level (`project_id IS NULL`) event fans out to the resolution tree's dependents: the tail serves it followed by one upsert for every project row of that name, under the same event id, so an `/agents` org save re-renders the project-qualified CR pairs (`<name>--r<projectId8>`) that dispatch uses instead of leaving them baked with the previous recipe. A project-level event serves only itself.

## FR2 — The per-agent cursor

- FR2.1: Each registered cluster-agent carries its own `catalog_cursor` high-water mark; a fresh registration starts at null, the never-resynced signal.
- FR2.2: Cursor advancement is monotonic — an older ack can never move it backwards and replay the whole tail — and a null cursor is set even by an ack of zero, so an agent that applied an empty snapshot still lands in tail mode.

## FR3 — The catalog-events endpoint

`GET /api/cluster-agents/{id}/catalog-events` is the fan-out sibling of
claim: per-agent bearer auth, at-least-once delivery via an `ack`
query parameter rather than advance-on-read.

- FR3.1: The endpoint authenticates exactly as claim does — no bearer is 401, and a valid token presented against another agent's id is 403.
- FR3.2: A never-resynced agent is answered with the full current catalog (`mode: "snapshot"`), each entry carrying its resolved definition inline, plus the cursor to ack once everything is applied — the bootstrap that replaced the Helm seed hook's deploy-ordering guarantee.
- FR3.3: The same tail is re-served until the agent's next call acks the cursor it finished applying; after the ack only newer events follow. A crash between read and apply therefore re-delivers instead of silently skipping.
- FR3.4: A deleted override resolves to a null definition — the delete-the-CRDs signal — and rapid saves of one entry collapse into a single resolved entry per response.

- FR3.5 *(added 2026-09-02, #1727)*: `?snapshot=1` answers with the full current catalog even for an agent holding a stored cursor — the boot-resync request. The response hands back the STORED cursor rather than the snapshot's max, so the agent follows up by tailing: a definition deleted while the agent was down is absent from the snapshot, and acking past its event would leak its CR pair forever. Upserts the tail then replays re-apply the same current row, a no-op.

## FR4 — The cluster-agent sync loop

- FR4.1: Each tick fetches the unapplied batch and lands every entry in this cluster — a resolved definition becomes an applied CRD pair, a null one deletes the pair under its qualified name — remembering the response cursor as the ack for the next call.
- FR4.2: A TRANSIENT failure (network, 5xx) keeps the previous ack, so the whole batch is re-served next tick and the failed apply retried without bookkeeping; a permanent one refuses instead (FR8.4); a 401 rotates the identity through re-registration rather than reading as an error.
- FR4.3: An empty batch is the only idle outcome — it backs off doubling to the cap while still advancing the ack, so an empty snapshot lands the agent in tail mode.
- FR4.4: The loop signals its first successful sync exactly once — the gate the claim loop's start awaits, bounded by a timeout so a wedged API cannot keep a cluster from ever claiming — and threads the ack between ticks.
- FR4.5: The per-cluster values the chart used to template into the committed seed ride the sync loop's environment instead; every unset value omits the block it feeds.
- FR4.5.1: The API URL rendered into station pods can differ from the one the agent itself dials: `LORE_POD_API_URL` wins over `LORE_API_URL`, so a host-run agent on `localhost` still hands its minikube pods a reachable `host.minikube.internal` address.
- FR4.6: The loop is each cluster's only catalog writer: it applies over whatever CR is live — whatever label an older writer (the retired Helm seed, lore-api's push) left on it — and never reads a CR to decide whether it may.

- FR4.7 *(added 2026-09-02, #1727)*: Every boot's first landed sync is a FULL snapshot resync, not a tail from the stored cursor. Applied-state is a function of row content AND the binary's rendering, while the cursor only tracks row content — so an apply a dying pod lost during a rollout (the 12Gi pod_resources save the fleet never rendered, every tdd-round pod OOMing at the 1Gi default), or a CR an older binary rendered differently, was otherwise never repaired despite a green apply-status row. The resync flag survives failed and unauthorized polls and releases only when a sync lands.

## FR5 — The CRD builder

One mapping from a resolved row to the CRD pair, successor to both the
seed generator and lore-api's push mirror
(`libs/shared/src/outbound/project/agents/agent-crd.ts`).

- FR5.1: An LLM recipe renders with the full seed parity — LLM secret, git identity env, MCP entry, skills appended after `lore-context`, the pipeline-tool deny with recipe denies after, the telemetry sink, and the output watch — when every per-cluster value is set.
- FR5.2: A satellite's empty options omit the MCP block, the skills block, the LLM secret, the http sink and the `{context}` placeholder together — a recipe must never point at a URL its pod cannot reach.
- FR5.3: A station-mode row renders the exec-vendor shape on the cluster's lore-station image with the ingest token, the LLM secret only where `needs_model` says so, its dgraph env repointable per cluster, and a command fallback derived from the def-stripped name.
- FR5.4: A read-only recipe (`repo_workdir: false`) omits the working directory, and a promptless LLM recipe is rejected before it can reach an apply.

- FR5.5: A definition's `config.pod_resources` block merges per key onto the Station pod template's default resources, so an operator raises one station's memory ceiling as catalog data rather than a release; a row without one keeps the platform default (512Mi/1Gi memory, 2Gi/4Gi ephemeral-storage).

## FR6 — Qualified names end the override collision

Two repos overriding the same task type used to collide on one
cluster-wide CR name; the last save silently replaced the other repo's
live recipe.

- FR6.1: An org default keeps the bare CR name; a per-repo override folds the project id into it, and both CRs of the pair plus the `agentDefRef` between them carry the qualified spelling.
- FR6.2: The Floor's dispatch points each visit's `stationRef` at the spelling the sync applied — qualified when the repo holds an override row, bare otherwise — resolved at enqueue time through the one spec builder every door shares. An override that every REPORTING cluster refused does NOT earn the qualified name: the CR behind it will never exist (FR8.1 refuses to render it), so pointing dispatch there turns "runs on the org default" into "Station or AgentDefinition not found" — exactly how central's reviews went down on 2026-09-01, qualification and the render contract each being safe alone. Absence of a verdict is not refusal, one cluster's success outvotes another's refusal, and the fallback is silent here and loud on the /agents page, where FR9.6 names the cluster and the reason.

## FR7 — Usage visibility

The catalog is the roster and the blueprints are one consumer of it, so
"is this definition used?" was answerable only by grep. The `/agents`
page now shows, per definition, exactly where it is dispatched from.

- FR7.1: A pure walk over the blueprint graphs maps every station a node resolves to — inherited agent nodes to their line's name, explicit `station_ref`s to their own name, non-agent pod nodes to `def-<type>`, human nodes skipped — and a blueprint-less task type like runbook is deliberately absent, which is why usage alone cannot define the roster.
- FR7.2: `GET /api/agent-definitions/usage` publishes the walk as a stable, name-sorted wire shape built from the builtin blueprints baked into the image. ([validated by maps the walk's refs to snake_case wire entries sorted by name @ec313cf5](../../apps/lore-api/src/transport/routes/agent-definitions/usage.test.ts#L5), [validated by keys the usage entries by definition name on 200 @f4d838b7](apps/web-ui/src/lib/agents-api.test.ts#L121), [validated by returns null when env is missing — unknown, never known-empty @af23a171](apps/web-ui/src/lib/agents-api.test.ts#L149), [validated by returns null on a non-ok response (a stale lore-api 404s exactly here) @f279ba1d](apps/web-ui/src/lib/agents-api.test.ts#L154), [validated by returns null when fetch throws @cef7ea59](apps/web-ui/src/lib/agents-api.test.ts#L159), [validated by an ok response with no usage key is a known-empty envelope, not unknown @c285149f](apps/web-ui/src/lib/agents-api.test.ts#L166))
- FR7.3: The repo `/agents` list renders each definition's references, telling the three unreferenced shapes apart: blueprint nodes when they exist, "runs as a single agent" for a blueprint-less LLM/ingest task type, and a dormant flag only for a station-mode definition nothing references. ([validated by shows the blueprint nodes that use a definition, naming each line once with its nodes grouped and duplicates collapsed @5b7ed24c](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L136), [validated by an unreferenced claude-code definition reads as a single-agent task type, not dormant @4231c177](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L157), [validated by an unreferenced station-mode definition is flagged as not referenced by any assembly line @c7ea193d](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L167), [validated by renders one table row per definition under the Name/Scope/Model/Timeout/Mode/Used by/Last 30 days columns @02d5bd5b](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L26), [validated by null usage (endpoint unreachable) renders a dash, never an unreferenced claim @07ac7829](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L182), [validated by the Mode cell shows the deduped line names for a referenced claude-code recipe, single agent for a blueprint-less one, and the raw mode when usage is unknown @bac5dc06](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L190), [validated by the Mode cell keeps the station tag even when lines reference the station @730b17ce](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L263))

- FR7.4: The global `/agents` page renders the org-default catalog — the floor definitions' settings via `GET /api/agent-definitions` (`503 no_floor` when no floor is configured), no per-repo layer — as the same table — with `orgEditable` each row links to the global org-default editor (`/agents/edit/[name]`, specs/lore-agents FR24); without it the table renders read-only with no Edit column. ([validated by lists the floor's loop-tdd settings on claude-opus-4-7, the re-cinq/otto variant not applied @f6eb91b0](../../apps/lore-api/src/transport/routes/agent-definitions/org-list.test.ts#L78), [validated by answers 503 no_floor, not the shipped md files, when no floor is configured @3b8714c3](../../apps/lore-api/src/transport/routes/agent-definitions/org-list.test.ts#L117), [validated by a null base renders the read-only org catalog — no Edit column, org-default hint @5106692f](apps/web-ui/src/app/repos/[owner]/[repo]/agents/AgentList.test.tsx#L227), [validated by returns the org catalog envelope on 200 @37873e3a](apps/web-ui/src/lib/agents-api.test.ts#L92), [validated by `agents-api.test.ts@cf5dd01f`](apps/web-ui/src/lib/agents-api.test.ts#L97), [validated by `agents-api.test.ts@ee0b327e`](apps/web-ui/src/lib/agents-api.test.ts#L102), [validated by `agents-api.test.ts@e130f037`](apps/web-ui/src/lib/agents-api.test.ts#L107), [validated by `agents-api.test.ts@50225550`](apps/web-ui/src/lib/agents-api.test.ts#L114))

## FR8 — The render contract (2026-09-01 incident)

A catalog write could produce a CR that cannot boot, with the first
signal a dead pod minutes later: a `gemini-2.5-pro` edit rendered with
the anthropic key on a cluster whose mcp/skills env was silently unset,
while a `def-github_action` leftover 422'd forever and head-of-line
blocked the whole tail. The contract closes the class.

- FR8.1: `validateCatalogEntry` refuses — with a reason — an entry whose CRD name Kubernetes can never accept, an LLM recipe without a prompt, a model no credential family claims, a model (or the modelless claude default, the same default the render uses) whose family this cluster holds no key for, and a `needs_model` station on an anthropic-less cluster; a served family, a deterministic station and a keyless bare cluster pass.
- FR8.2: The credential key follows the MODEL's family (claude→anthropic, gemini→gemini, gpt/oN→openai), and comes first; the cluster's other family keys follow it *(amended 2026-09-29)*, because a line node's `model:` overrides the recipe's per run and can pick another vendor's CLI — `analyse-specs` on claude-sonnet-4-6 over a gemini recipe ran with only the gemini key and died "Not logged in". The map rides env as JSON (`toJson` chart-side, `JSON.parse` boot-side — a malformed value throws out of boot instead of silently degrading validation), and the legacy `llmSecretKey` remains the anthropic channel, winning that slot over the map so a laptop's `CLAUDE_CODE_OAUTH_TOKEN` override keeps working.
- FR8.3: A cluster's catalog capability is DECLARED (`LORE_CATALOG_PROFILE`), never inferred: `full` refuses to boot without the mcp, skills and events URLs AND an anthropic credential key; `bare` renders the satellite shape on purpose; a value outside the two exact words refuses to boot rather than silently reading as bare.
- FR8.4: A refusal — from the validator or an apiserver 400/422 — is PERMANENT for that (row, cluster) pair: the loop records the reason, acks past it, and leaves the previous CR live; only transient failures re-serve the batch. An apiserver refusal may leave the pair half-applied (the Station half lands first) — the refusal names that.
- FR8.6: lore-api's own CRD push is gone: a `/agents` save writes the row and its catalog event, nothing else — the sync loop is the ONLY writer that turns catalog data into CRs, so no unvalidated render can reach a cluster through the save door. ([validated by deletes an agent by name @4b62c3cf](../../apps/lore-api/src/transport/routes/agent-definitions/agents-route.test.ts#L580))

## FR9 — What each cluster did, after the pod is gone

The ack cursor says how far a cluster has READ. Nothing said what it did
with what it read: a refusal lived in one pod's stdout and died with the
pod. On 2026-09-01 a cluster refused an entry for two hours with no
record anywhere, and a satellite refusing every recipe overnight would
have left nothing at all behind.

- FR9.1: Each cluster's verdict on each definition is stored as CURRENT state, never a history — a later success erases the refusal it replaces, because a page still showing a fixed problem is worse than one showing nothing — and is scoped per cluster and per project, so a satellite's refusal is not hidden by central's success and an override's verdict is not confused with the org default's.
- FR9.2: A batch is written in one statement and read with its cluster's name already joined on, so reporting costs one round trip however many entries it carries and the read needs no second lookup; an empty batch writes nothing.
- FR9.3: `POST /api/cluster-agents/{id}/catalog-status` records the verdicts under the same per-agent bearer auth as claim and catalog-events — a cluster reports only as itself — and rejects a malformed report whole rather than recording half of it.
- FR9.4: The sync loop reports one structured verdict per entry it touched — applied, refused with its reason, deleted — in the order it touched them. The report is best-effort and comes AFTER the applies: a cluster that cannot report keeps syncing, because a failed report costs visibility and must never cost delivery.

## Retired mechanisms

**The sync itself is gone (2026-10-02).** `GET /api/cluster-agents/{id}/catalog-events`
and `POST /api/cluster-agents/{id}/catalog-status` are deleted from lore-api
with the rest of the cluster-agent routes (FR3, FR9.3), because the cluster
agent that read the one and posted the other no longer runs. FR9.5 had the
verdicts ride the usage endpoint so the `/agents` page could answer "did it
land": the usage endpoint no longer carries `applied`, and answers only where
a definition is used. The statements above record how the fan-out worked;
`lore.agent_definitions` stayed the store the `/agents` pages edit until
2026-10-31, when the floor became the only store (#3995) and migration 0122
dropped the table.

**The Rollout column is gone (2026-10-02).** FR9.6 had the `/agents` page
tell three answers apart per definition: a refusal naming the cluster and
its reason, an all-applied summary by cluster count, and "not reported".
The column went with the Clusters page: nothing gives Lore's cluster agent
work since `apps/floor` was deleted, so its verdicts no longer describe
anything that runs. The external floor reads its agent definitions from the
pipeline files, not from this catalog.

**The Helm catalog seed is gone (2026-09-21, #2010).** The `ai-agents`
chart used to server-side-apply a catalog generated from
`scripts/task-types.yaml` on every umbrella upgrade. Central switched the
hook off at the 2026-09-01 cutover, but `deploy-ai-agents.yml` overlaid the
subchart's `seedCatalog: true` above terraform's `false`, so every deploy
still re-seeded central and reverted the models chosen in `/agents` until a
cluster-agent restart re-synced them. Satellites and laptop minikubes had no
other writer at all.

Deleted together: the hook Job and its RBAC, the generated
`catalog-seed.yaml`, floor's `gen-catalog` CLI and its builders, the
catalog-drift PR check, `HttpAgentCatalog`, the ai-agents chart values only
the seed read, and the sync loop's ownership guard (`ownSeeded`, the
`skipped` verdict). The per-cluster render values the seed templated now
reach every cluster-agent through its own `catalog:` values — the central
chart, the standalone satellite chart (`install-satellite.sh` routes
`--telemetry-url`/`--skills-url`/`--mcp-url` there) and `dev-local.sh`,
which scopes them to the host-run agent's command. The `skipped` state stays
readable in `catalog_apply_status` for rows written before the guard went.

`scripts/task-types.yaml` itself went on 2026-09-21: resolution is project
→ org, and the shipped defaults are markdown files lore-api seeds at boot.
