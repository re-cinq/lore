---
title: How Lore works
description: The parts of a Lore install and who calls whom, how a ticket becomes a pull request, and how context is collected, stored and handed to agents and developers.
sidebar:
  order: 2
---

This page explains how the parts of a Lore install work together. It is for someone deciding whether to run Lore, or operating an install and wanting to know where a piece of work goes. The words it uses (assembly line, station, loop) are explained in [What Lore is](/lore/start/what-is-lore/), together with the list of loops and parts.

Lore leans on two projects of its own. [The floor](https://re-cinq.github.io/floor/start/what-is-floor/) runs the assembly lines. [The ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/concepts/overview/) runs each agent in a pod of its own. This page describes only what Lore adds and how it connects to them.

## Who calls whom

```text
GitHub ───────── webhooks ─────────────────────────────────▶ lore-api
web UI ───────── every read and write ─────────────────────▶ lore-api
Claude Code ──── Lore MCP adapter on the laptop ───────────▶ lore-api
agent pod ────── MCP over HTTP ──▶ lore-mcp gateway ───────▶ lore-api
lore-api ─────── starts runs, puts the assembly lines ─────▶ the floor
the floor ────── asks for each agent's git credential ─────▶ lore-api
the floor ────── starts each agent ──▶ ai-agent-subsystem ──▶ agent pod
stations ─────── claims and reports its station visits ────▶ the floor
stations ─────── starts runs on a schedule or an event ────▶ the floor
lore-api, stations ─── read and write ─────────────────────▶ lore-db
lore-api ─────── reads and writes the traceability graph ──▶ Dgraph
lore-api ─────── mirrors what it ingests (when enabled) ───▶ Utopia
lore-api, stations ─── act on repositories as the App ─────▶ GitHub
```

| Part | Who calls it | What it does for the others |
| --- | --- | --- |
| lore-api | GitHub, the web UI, the laptop adapter, the gateway, the floor | the one HTTP API: context, memory, search, ingest, runs, settings, sign-in. It writes every GitHub webhook to the event table and mints the git credential of each agent visit |
| stations | the floor (visits), courier CronJobs | the fixed steps of the assembly lines, such as opening a pull request or posting a review. It is also the scheduler: it emits the timed ticks, drains the event table and starts runs |
| lore-mcp gateway | agent pods | the same MCP tools a developer has, served over HTTP to the agents for their whole run |
| web UI | people | the pages: repositories, loops, runs, plans and settings. It has no database of its own and reads everything through lore-api |
| lore-db | lore-api, stations | PostgreSQL with pgvector: the ingested documents with their embeddings, memory, tasks and the event table |
| Dgraph | lore-api | the traceability graph: specs and their statements, ADRs, tests, coverage, and which test validates which statement |
| the floor | lore-api, stations | runs each assembly line from its pipeline file. Lore uses it as its only engine |
| ai-agent-subsystem | the floor | starts each agent in a pod. An agent runs on Claude or Gemini |
| Utopia | lore-api | optional knowledge store. When enabled, lore-api pushes what it ingests there and context can be read from it |

Lore never calls a developer's laptop or an agent pod. Both call in.

## How a ticket becomes a pull request

A ticket is a GitHub issue with a `priority:*` label in a repository whose implementation loop is switched on. See [The implementation loop](/lore/use/implementation-loop/) for how to file one.

1. GitHub sends the repository's events (issues, pull requests, pushes, CI results) to lore-api, which checks the signature and writes each one to the event table, `pipeline.events`.
2. The stations service drains that table and also adds its own timed ticks to it. Every five minutes the implementation loop's tick picks the next ticket of each repository and starts a run of the `implementation-loop` line on the floor.
3. The floor walks the line. At each agent station it has the ai-agent-subsystem start a pod with the agent's model, image and prompt. The pod clones the branch with a credential lore-api gives it, calls `lore_assemble_context` through the gateway, writes tests and code, and pushes.
4. At each service station the stations service does the step with Lore's GitHub App: it opens the pull request, marks it ready, comments on the ticket.
5. Waiting for CI is a station too. The `pr-ready-check` sweep reads the pull request's checks every two minutes and reports the verdict. A red build goes back to an agent with what failed.
6. When the pull request leaves draft, the code review loop reviews it, where that loop is switched on. A person merges it, or the auto-merge loop does where it is switched on.
7. When the run ends, the `run-settled` station settles the task, comments on the ticket and writes what the run did to memory as an episode.

A pull request someone else opens takes the same path from step 1: where the code review loop is on, its `pull_request` event starts a run of the `code-review` line. Plans, triage, spec tickets and spec upkeep are other lines started the same way, from an event, a schedule or a person's action in the web UI.

## How context is collected, stored and pulled

Context is what an agent or a developer reads before working on a repository: its conventions, specs, ADRs, history and what earlier sessions learned.

```text
COLLECT                              STORE (lore-db, Dgraph)         PULL
                                                                     
push to the default branch                                            
  lore-ingest.yml posts files ────▶  chunks with embeddings ──┐
  lore-code-trace posts specs,                                │
  ADRs and test reports ──────────▶  traceability graph ──────┤
                                                              │
finished runs, developer sessions,                            ├──▶ lore_assemble_context
lore_write_episode ───────────────▶  episodes                 │    lore_search_context
                                       │ model extracts       │    lore_search_memory
                                       ▼                      │    lore_query_graph
                                     facts, entities, edges ──┤         │
lore_write_memory ────────────────▶  memories ────────────────┘         ▼
                                                               agents and developers
                                                                        │
                                   new learnings feed back in ◀─────────┘
```

### Collected from each push and from the work itself

Onboarding a repository adds a workflow, `.github/workflows/lore-ingest.yml`. On every push to the default branch it posts the changed files to lore-api, and runs the `lore-code-trace` binary, which posts the changed specs and ADRs to the traceability graph. A second workflow, `lore-tests.yml`, runs the test suite and posts which tests passed and what they covered. Context therefore follows the default branch, push by push, with no schedule.

The rest comes from the work. When a run ends, the `run-settled` station writes an episode of what it did. Agents and developers can write memories and episodes themselves with `lore_write_memory` and `lore_write_episode`. Every write has secrets, keys and connection strings stripped before it is stored.

### Stored in PostgreSQL and Dgraph

Each ingested file is split into chunks. Each chunk is stored in lore-db with an embedding, a 768-wide vector from Vertex AI or an OpenAI-compatible endpoint. From each episode a model extracts facts, plus the entities and relations they name (services, teams, technologies), which are kept as a graph in the same database. A fact that contradicts an older one replaces it, and facts nobody reads lose weight over time. The traceability graph of specs, statements and tests is kept in Dgraph.

### Pulled in one call

An agent or a developer calls `lore_assemble_context` with a description of the task. lore-api searches the chunks, facts, memories and graph, ranks what it finds and returns one ordered block within a token budget. The search tools return the same sources piece by piece. See [Lore's tools](/lore/use/tools/) for each tool.

Agents get no context ahead of their run. Each agent's prompt tells it to call `lore_assemble_context` first, through the gateway, and it can search and write memory for the rest of the run.

### With Utopia

Utopia is optional and off by default. When it is enabled, lore-api also pushes every ingested document, commit, issue, pull request, memory and episode into the repository's Utopia knowledge base, and context assembly can read from Utopia instead of Lore's own store. The collecting side does not change. See [The Utopia sync](/lore/contribute/utopia-sync/).

## Where to go next

- [What Lore is](/lore/start/what-is-lore/): the words, the loops and the parts of an install.
- [Connect Claude Code](/lore/use/connect-claude-code/): give your own sessions the same context the agents read.
- [Install](/lore/install/): run Lore on your cluster.
- [Architecture](/lore/contribute/architecture/): the same system from the code, for contributors.
