---
title: Architecture
description: How Lore's code is laid out and how its parts fit together, for people who change Lore itself. Deployables and libraries, the event bus, scheduling, ingestion, search, memory, and how Lore uses the floor and the agent gateway.
sidebar:
  order: 1
---

This page is for people who change Lore's code. It maps the repository to the running system: which folder becomes which deployable, how a trigger reaches a run, how context gets into the stores and back out. Read [How Lore works](/lore/start/how-it-works/) first for the parts of an install and who calls whom. This page does not repeat that.

The design records behind it are the ADRs in [`adrs/`](https://github.com/re-cinq/lore/tree/main/adrs). Where a section rests on one, it links it.

## The repository

| Folder | What it holds |
| --- | --- |
| [`apps/lore-api`](https://github.com/re-cinq/lore/tree/main/apps/lore-api) | the REST backend (`/api/*`), a hapi server. One folder per endpoint under `src/transport/routes/`. It owns ingest, search, memory, runs, plans, settings, sign-in and the GitHub webhook. No MCP |
| [`apps/stations`](https://github.com/re-cinq/lore/tree/main/apps/stations) | the stations service: Lore's floor stations (`code-review/`, `planning/`, `merge/`, `onboard/`, `implementation-loop/` and others), the sweeps under `src/work/` (one folder per sweep), and the event drain under `src/events/` |
| [`apps/mcp-server`](https://github.com/re-cinq/lore/tree/main/apps/mcp-server) | the MCP adapter. Over stdio on a developer's laptop, and over HTTP as the `lore-mcp` gateway for agent pods. It holds no database and proxies every tool to lore-api ([ADR-032](https://github.com/re-cinq/lore/blob/main/adrs/ADR-032-split-local-remote-api.md)) |
| [`apps/web-ui`](https://github.com/re-cinq/lore/tree/main/apps/web-ui) | the Next.js web UI. It has no database pool and reads through typed clients generated from lore-api's OpenAPI document. Outside the npm workspaces, with its own lockfile |
| [`apps/lore-code-trace`](https://github.com/re-cinq/lore/tree/main/apps/lore-code-trace) | a Go binary that runs in each repository's CI, posts changed specs and ADRs, runs the test suite and posts the test report |
| [`apps/agent-image`](https://github.com/re-cinq/lore/tree/main/apps/agent-image) | the container image an agent's pod works in |
| [`apps/vscode-extension`](https://github.com/re-cinq/lore/tree/main/apps/vscode-extension) | an editor extension that highlights code a spec statement links to |
| [`libs/shared`](https://github.com/re-cinq/lore/tree/main/libs/shared) | `@re-cinq/lore-shared`, the code with more than one consumer: domain models, ports and their Postgres and in-memory adapters, the event bus, the scheduler, the LLM and embedding providers, the shipped agent definitions |
| [`libs/server-core`](https://github.com/re-cinq/lore/tree/main/libs/server-core) | `@re-cinq/lore-server-core`, the light logic both the MCP adapter and lore-api import, kept free of the server's heavy dependencies: the API proxy client, context assembly and its YAML templates |
| [`libs/assembly-lines`](https://github.com/re-cinq/lore/tree/main/libs/assembly-lines) | `@re-cinq/lore-assembly-lines`, the floor pipeline files of Lore's lines under `src/floor-pipelines/` |
| [`libs/sdk`](https://github.com/re-cinq/lore/tree/main/libs/sdk) | `@re-cinq/lore-sdk`, the typed client published to npm, its station helpers, and the fake Lore for tests. lore-shared depends on it, never the reverse. See [the SDK](/lore/sdk/install/) |
| [`deploy/chart`](https://github.com/re-cinq/lore/tree/main/deploy/chart) | the `lore-platform` umbrella chart: subcharts for lore-api, the gateway, stations, web UI and lore-db, plus templates for Dgraph, namespaces, ingresses and network policies |
| [`deploy/install`](https://github.com/re-cinq/lore/tree/main/deploy/install) and [`deploy/databases`](https://github.com/re-cinq/lore/tree/main/deploy/databases) | the `lore-install` chart a customer installs, which carries lore-platform, the floor and Utopia, and the `lore-databases` chart |
| [`deploy/chart/charts/ui-helm/migrations`](https://github.com/re-cinq/lore/tree/main/deploy/chart/charts/ui-helm/migrations) | the ordered SQL migrations a Helm hook applies to lore-db on every upgrade, tracked in `lore.schema_migrations` |

Inside each package, code sits in layers: `transport` (routes, handlers), `work` (use cases), `outbound` (adapters to Postgres, GitHub, the floor, models), `domain` (pure types and rules) and `lib`. Which folder may import which is written in [`layers.yaml`](https://github.com/re-cinq/lore/blob/main/layers.yaml) and enforced by the `lore/no-cross-layer-import` lint rule. Every persisted shape is declared once in [`libs/shared/src/domain/models/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/domain/models): a Zod schema, its type, and the map from fields to columns.

To run the stack on your machine, see [Contributing](/lore/contribute/contributing/).

## The event bus

Every trigger goes through one table, `pipeline.events` ([ADR-044](https://github.com/re-cinq/lore/blob/main/adrs/ADR-044-event-router-owns-the-event-bus.md)).

```text
GitHub webhook ──▶ lore-api ── maps to github.* events ──┐
                                                          ├──▶ pipeline.events
stations scheduler ── cron.<name>.tick ──────────────────┘         │
                                                                    │ one row per subscriber,
                                                                    │ in the same statement
                                                                    ▼
                                                      pipeline.event_deliveries
                                                                    │
                                     stations drain: claim, dispatch by event name,
                                     retry with backoff, then dead-letter
```

- **In.** GitHub delivers to lore-api's `POST /api/webhook/github`, which verifies the HMAC signature and maps each delivery to a `github.*` event (for example `github.pull_request.ready_for_review`). The App's own deliveries arrive at `POST /api/webhook/github-app`.
- **Fan-out.** Inserting an event also inserts one `pipeline.event_deliveries` row for each subscriber of that event name in `pipeline.event_subscriptions`. The insert is idempotent on a dedupe key. `pipeline.events` itself carries no status.
- **Out.** The stations service claims its own deliveries with `FOR UPDATE SKIP LOCKED`, runs the handler registered for the event name (`apps/stations/src/events/`), and marks the delivery done, failed for a retry, or dead. A reaper returns deliveries stuck past their visibility timeout.
- **Keeping it small.** The `events_prune` and `telemetry_prune` ticks delete handled rows and old telemetry.

The ports are [`event-reporter-port.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/events/event-reporter-port.ts) (insert) and [`event-deliveries-port.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/events/event-deliveries-port.ts) (claim and settle).

## Scheduling

The stations service is the scheduler. It emits a `cron.<name>.tick` event per schedule from [`cron-emitters.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/scheduler/cron-emitters.ts) and answers each one with the sweep that declares it. A sweep either does a small data job (reading pull requests, pruning tables) or starts runs on the floor. A few daily data jobs instead run as Kubernetes CronJobs (`courierJobs` in the stations chart) that post one station, `POST /api/stations/<name>`, and exit ([ADR-019](https://github.com/re-cinq/lore/blob/main/adrs/ADR-019-scheduled-job-runtime-split.md)).

| Tick | Schedule | What it does |
| --- | --- | --- |
| `merge_check` | every minute | notices merged and closed pull requests and starts the `merge` line |
| `pr_ready_check` | every 2 minutes | reads CI and mergeability and answers the runs waiting on them |
| `implementation_loop` | every 5 minutes | picks the next ticket of each repository and starts an `implementation-loop` run |
| `auto_merge` | every 5 minutes | starts an `auto-merge` run for each reviewed pull request, where the loop is on |
| `issue_triage` | every 2 minutes | starts triage runs for issues marked for triage |
| `daily_digest` | every 15 minutes | starts the digest of each repository that is due |
| `spec_upkeep` | Mondays 10:00 UTC | starts a `spec-upkeep` run per onboarded repository |

The full list, the courier CronJobs among it, is on [Scheduled jobs](/lore/contribute/scheduled-jobs/).

## How Lore uses the floor

[The floor](https://re-cinq.github.io/floor/start/what-is-floor/) is Lore's only engine ([ADR-049](https://github.com/re-cinq/lore/blob/main/adrs/ADR-049-external-floor.md)). Lore reaches it through `@re-cinq/floor-client` (`FLOOR_API_URL`, `FLOOR_SERVICE_TOKEN`) and holds no Kubernetes client. What Lore supplies:

| Lore supplies | Where | How it reaches the floor |
| --- | --- | --- |
| the lines | [`libs/assembly-lines/src/floor-pipelines/*.yaml`](https://github.com/re-cinq/lore/tree/main/libs/assembly-lines/src/floor-pipelines), one [pipeline file](https://re-cinq.github.io/floor/specs/pipeline-file/) per line | lore-api puts every file to the floor at boot. A file's content is its version, so only a changed file becomes a new version |
| the agents | [`libs/shared/src/agent-defaults/<name>.md`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/agent-defaults), one [agent file](https://re-cinq.github.io/floor/specs/agent-file/) per agent: frontmatter for model, image, timeout and config, body for the prompt | added to a pipeline file when it is loaded, and seeded onto the floor only when the floor holds no agent of that name. After that the floor's copy runs. A shipped prompt change needs a floor migration under [`apps/lore-api/src/work/floor/migrations/`](https://github.com/re-cinq/lore/tree/main/apps/lore-api/src/work/floor/migrations) |
| the service stations | `apps/stations/src/`, written with `@re-cinq/floor-station` | the stations service claims their visits from the floor |
| the starts | sweeps and event handlers in stations, routes in lore-api | `lines.start` through the floor client. lore-api records who started each run |
| git credentials | `POST /api/floor/git-credential` on lore-api | the floor asks for one per agent visit. lore-api grants it only to a run whose start it recorded |

A pipeline file names its agents from its stations and never carries their prompts. How the floor walks a line, and what a station, run and visit are, is in the floor's [glossary](https://re-cinq.github.io/floor/concepts/glossary/).

The web UI shows the floor's runs: lore-api reads them through the floor client and relays the floor's live feed onto the browser's WebSocket ([ADR-048](https://github.com/re-cinq/lore/blob/main/adrs/ADR-048-one-websocket-for-live-channels.md)). Older runs that only exist in `pipeline.assembly_runs` are read from Postgres.

## Agent pods and the gateway

The floor has the [ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/concepts/overview/) run each agent in its own pod, on Claude or Gemini. Lore's part is the context the pod can reach.

Each shipped agent definition that needs Lore lists one MCP server in its config:

```yaml
mcp_servers:
  - name: lore
    transport: http
    url: ${LORE_MCP_URL}
    visit_token: { audience: lore, scopes: [context:read, context:write] }
```

How that entry becomes the pod's MCP configuration is the subsystem's: see [Connect MCP servers](https://re-cinq.github.io/ai-agent-subsystem/tasks/connect-mcp-servers/). The URL is the `lore-mcp` gateway, which is `apps/mcp-server` run with `LORE_MCP_HTTP=1` and `LORE_MCP_SERVER_MODE=agent`. In agent mode it leaves out the tools that only make sense on a laptop. The pod uses it for the whole run: it calls `lore_assemble_context` first, then searches and writes memory as it works. Nothing is fetched for the pod before it starts.

The gateway also serves the agent-skills registry at `/skills/<name>.tar.gz`, from which a run's skills and hooks are fetched into the pod.

An agent that edits code does not run the repository's build in its pod. The pull request's CI is the judge, and the pod reads the verdict with `lore_get_ci_failures`.

## Ingestion

Context reaches the stores from each repository's CI on every push to its default branch, never from a schedule. Onboarding puts two workflows in the repository.

| Workflow | Step | Calls | Writes |
| --- | --- | --- | --- |
| `lore-ingest.yml` | posts the changed files (all tracked files on a manual dispatch) | `POST /api/ingest` | chunks in lore-db: each file classified, chunked, upserted and embedded ([`ingest.ts`](https://github.com/re-cinq/lore/blob/main/apps/lore-api/src/work/spec-trace/ingest.ts)) |
| `lore-ingest.yml` | `lore-code-trace docs --post` | `GET /api/repos/{owner}/{repo}/ingest-state`, then `POST /api/repos/{owner}/{repo}/ingest` | specs, ADRs and their statements in the traceability graph |
| `lore-tests.yml` | `lore-code-trace --post` runs the suite through `.lore/test-commands.yml` | the same delta route | tests, coverage ranges, and `validated_by` / `violated` links |

The workflow template is [`ingest-workflow.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/ingest-workflow.ts). The binary parses lcov, cobertura and JSON coverage itself, so the server never parses coverage. The test interface is described in [`specs/project-test-interface/`](https://github.com/re-cinq/lore/tree/main/specs/project-test-interface).

Chunks live in a `chunks` table per team schema, with an org-wide shared schema as the fallback. The traceability graph lives in Dgraph. When Utopia is set up, ingest also mirrors each document into the repository's Utopia knowledge base ([ADR-052](https://github.com/re-cinq/lore/blob/main/adrs/ADR-052-code-to-spec-graph-mirrored-in-utopia.md), [The Utopia sync](/lore/contribute/utopia-sync/)). A failed mirror is logged and counted, never an ingest failure.

## Search

Search over chunks is hybrid ([`db.ts`](https://github.com/re-cinq/lore/blob/main/libs/server-core/src/outbound/db.ts)): a vector search over an HNSW index and a keyword search over a GIN index, merged with Reciprocal Rank Fusion (`RRF_K = 60`). Embeddings go through the `EmbeddingProvider` chosen by `LORE_EMBEDDING_PROVIDER`: Vertex AI `text-embedding-005` by default, or any OpenAI-compatible endpoint, both 768 wide. When no embedding can be had, search falls back to keyword only.

Context assembly ([`context-assembly.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/knowledge/context-assembly.ts)) reads several sources in one call (the repository's documents and code, ADRs, memories, facts, episodes, history, the graph, linked repositories, `.claude/rules/*.md`) under a YAML template from [`libs/server-core/templates/`](https://github.com/re-cinq/lore/tree/main/libs/server-core/templates) (`default`, `implementation`, `review`, `research`) and fits the result to a token budget.

## Memory

Memory lives in the `memory` schema of lore-db. The MCP adapter proxies every memory tool to lore-api, and falls back to files under `~/.lore/memory/` only when no API is configured.

| Mechanism | What it does | Where |
| --- | --- | --- |
| Episodes | raw text (a run's summary, a session, an observation). A model extracts facts and graph entities from each one | `POST /api/episode`, `POST /api/session-summary` |
| Post-run episodes | the `run-settled` station writes one episode per finished run: its line, outcome, pull request and what each agent visit produced | [`run-episode.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/code-review/run-settled/run-episode.ts) |
| Temporal validity | each fact has `valid_from` and `valid_to`. A new fact whose embedding is at least 0.92 similar to an existing one invalidates it, and the conflict is recorded in `memory.fact_conflicts` | [`fact-contradictions.ts`](https://github.com/re-cinq/lore/blob/main/libs/server-core/src/work/memory/fact-contradictions.ts) |
| Conflicts in context | context assembly marks a fact with a recent conflict `[CONFLICT]` | `context-assembly-fetchers-content.ts` |
| Confidence tiers | `verified`, `observed` (from episodes), `inferred` (from memories), `stale`. Search and assembled context show the tier | `memory.facts.confidence` |
| Retrieval strengthening | every search raises the half-life of what it returned by 2 days (up to 365) and turns a `stale` fact back to `observed` | [`memory-search.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/knowledge/memory-search.ts) |
| Outcome feedback | when a task's pull request merges, the facts and memories that went into its context gain 5 days of half-life. A pull request closed without merging takes 3 away, down to 7 | `merge-check` |
| Importance decay | daily. Scores memories by `0.5^(age / half_life_days)`, evicts the lowest above 500 per agent, drops old invalidated facts above 2000, and turns facts unread for 30 days `stale` | [`importance-decay.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/work/importance-decay/importance-decay.ts) |
| Consolidation | daily. Asks a model for patterns across each repository's recent facts and stores them as memories | [`consolidation.ts`](https://github.com/re-cinq/lore/blob/main/apps/stations/src/work/consolidation/consolidation.ts) |
| Knowledge graph | entities and edges in `memory.entities` and `memory.edges`, updated on every episode, read by `lore_query_graph` and by `lore_search_memory` with `graph_augment` | [`live-graph.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/project/knowledge/live-graph.ts) |
| Redaction | every memory and episode write strips API keys, tokens, private keys and connection strings first | [`redact.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/lib/redact.ts) |

## Model calls outside agents

Small judgements inside stations and lore-api (extracting facts, curating an episode, consolidating) are direct calls through the vendor-neutral `LlmProvider` in [`libs/shared/src/outbound/llm/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/outbound/llm). Each use can run on its own vendor and model (`Llm.for(use)`, `LORE_<USE>_LLM_PROVIDER`, `LORE_<USE>_LLM_MODEL`). On the Anthropic provider, the system prompt and the tool schemas each carry a cache breakpoint ([`prompt-cache.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/outbound/llm/prompt-cache.ts)), so a change to one does not invalidate the other.

## Observability

lore-api sends OpenTelemetry traces. Every service serves Prometheus metrics on its `metrics` port, 9464 ([ADR-050](https://github.com/re-cinq/lore/blob/main/adrs/ADR-050-prometheus-grafana-metrics.md)). The chart's ServiceMonitors are switched on with `platform.monitoring.enabled`. The helpers are in [`libs/shared/src/outbound/otel/`](https://github.com/re-cinq/lore/tree/main/libs/shared/src/outbound/otel).
