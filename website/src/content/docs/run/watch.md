---
title: Watch what Lore does
description: Where to follow runs, loops and items waiting for a person, the usage and spend pages, the memory pages, the health check and the metrics.
sidebar:
  order: 3
---

This page is for the person who runs a Lore install and wants to see what it is doing. It goes from the work in flight to the numbers behind it, then to the health check and the metrics your monitoring reads.

## The pages at a glance

| Page | Sidebar | What it shows |
| --- | --- | --- |
| `/inbox` | Work, Inbox | everything across your repositories that has stopped and waits for a person |
| `/assembly-runs` | Work, Assembly runs | every run on the floor, live |
| `/assembly-runs/<id>` | from a run in the list | one run: its graph, its stations and what each agent did |
| `/repos/<owner>/<repo>/loops` | a repository's Loops tab | the repository's loops and the work each one holds |
| `/analytics` | Insights, Analytics | tasks, model calls, retrieval speed and scheduled jobs |
| `/spend` | Insights, Spend | what the model calls and the cluster cost |
| `/gaps` | Insights, Gaps | memory searches that found nothing |
| `/audit` | Insights, Audit | every memory read and write |
| `/episodes` | Knowledge, Episodes | the raw text Lore ingested, from which it extracts facts |
| `/graph` | Knowledge, Graph | the entities and relationships extracted from episodes and memories |

There is no task page. A link to a task id opens the newest run of that task, and an old `/pipeline` link opens `/assembly-runs`.

## The inbox

The inbox lists each item that waits for a person, the longest wait first, with chips to filter by kind and a detail pane with a link to the item. It holds two kinds of item, and only those in repositories you can open.

| Kind | What waits |
| --- | --- |
| Plan review | a plan in review, waiting for approval |
| Onboarding PR | an onboarding pull request that has not merged |

"Nothing is waiting." means the list is empty. Failed runs are not in the inbox. Find them with the status chips of the run list.

## The run list

`/assembly-runs` lists the runs of [the floor](https://re-cinq.github.io/floor/start/what-is-floor/), a page at a time, and updates as they move. A new run appears at the top without a reload. Each row shows the line, repository and branch, the status, the stages the run went through, its pull request, how long it took, when it started, who started it and what it cost.

Filter by status with the chips above the list. To see one repository's runs, pick it in the repository select. The address then carries `?repo=owner/name`, which you can bookmark or share. A repository's overview links to that filtered list as "All runs".

## A run's page

A run's page draws the run's assembly line as a graph. It opens on the part of the line the run touched. Beside the graph sits an inspector for the station you select. It picks the station that is running by itself, then a failed one, then the last one that finished.

| Part | What it shows |
| --- | --- |
| Graph | each station of the line, its state, and the model of each agent station |
| Inspector | the selected station's attempts, outcome, duration, model, files touched and who ran it |
| Transcript | what the agent said and which tools it called, live while it runs |
| Logs | the station's log |
| Pull request | its files and diffs, and its checks |

The run header carries **Cancel run**, or the task's cancel button when the run belongs to a task. **Run this station** in the inspector runs the selected station again in the same run, open or finished.

What a run, a station and a visit are is explained in the floor's [assembly run](https://re-cinq.github.io/floor/concepts/assembly-run/) and [station](https://re-cinq.github.io/floor/concepts/station/) pages.

## A repository's Loops tab

The Loops tab draws one pill per loop with its state and its switch. Below the switches is one board that joins the rows of every loop shown. Pick a loop's pill, or open the tab with `?loop=<key>`, to see that loop alone.

| Section | What it holds |
| --- | --- |
| Current | work a run is on now |
| Backlog | work waiting to start |
| Parked | work that waits for a person |
| Awaiting merge | work whose pull request waits to merge |
| Recently addressed | work done lately, newest first |

A paused loop says why on the tab, with a button to resume it.

## Usage and spend

`/analytics` and `/spend` are two tabs of one "Usage & spend" page.

`/analytics` shows these cards:

| Card | What it shows |
| --- | --- |
| Task Summary | all tasks, with succeeded, failed and active |
| LLM calls per day | a chart of model calls per day |
| Retrieval Performance (Last 7 Days) | for each retrieval tool, its calls and its p50, p95 and p99 time, against a budget of p95 under 200 ms |
| Usage by Task Type | tasks and input and output tokens per task type |
| Tasks by Repo | the number of tasks per repository |
| Daily Usage (Last 14 Days) | model calls and input and output tokens per day |
| Recent Job Runs | the scheduled jobs that ran, with duration, status, result and logs |

The same numbers are available to Claude Code through the `lore_get_analytics` tool.

`/spend` covers a time window you choose. It shows what Lore computes from the tokens of each model call (cost by vendor, model, kind, repository, task type, assembly line and cluster, and per day), the cost per unit of work, the vendors' own invoices where a billing key is configured, and the Kubernetes compute. Anthropic's billed total needs an Anthropic admin key and appears only when one is configured.

## Memory pages

| Page | What it shows |
| --- | --- |
| `/episodes` | episodes, the raw text Lore ingested (conversations, reviews, observations), with a source filter and the number of facts taken from each |
| `/graph` | entities and their relationships. A relationship that stops holding is marked invalid, not deleted |
| `/audit` | every memory read and write across the organization, newest first, filtered by agent and operation |
| `/gaps` | under "Zero-result searches", the searches for memory that returned nothing, grouped by query. Each is a question Lore could not answer |

## The health check

lore-api answers `GET /healthz` without a token. It is the probe Kubernetes reads, and it is never rate limited.

```bash
curl https://<api host>/healthz
```

| `status` | HTTP code | Meaning |
| --- | --- | --- |
| `ok` | 200 | lore-api serves and its database answers |
| `degraded` | 200 | lore-api serves, but embeddings fail (search falls back to keywords), a model call has a problem, or the GitHub webhook has one. The body names it under `llm` or `webhook` |
| `error` | 503 | the database cannot be reached. The body gives the reason |

Without a token the body holds `status` and any `llm` or `webhook` problem. With a token that has the `read` scope it also holds the database status, the embeddings report, and the tasks created today and pending:

```bash
curl -H "Authorization: Bearer $LORE_TOKEN" https://<api host>/healthz
```

## Metrics

Every Lore service serves Prometheus metrics at `/metrics` on port 9464. Set `lore-platform.platform.monitoring.enabled: true` in the install's values to render the ServiceMonitors and Lore's Grafana dashboards. This needs kube-prometheus-stack in the cluster. The floor's own metrics are listed in the floor's [metrics reference](https://re-cinq.github.io/floor/reference/metrics/).
