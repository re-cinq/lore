---
title: Tools
description: Every MCP tool Lore gives Claude Code, grouped by job, with where each one runs, whether it is cached, and which ones agent pods also get.
sidebar:
  order: 2
---

This page lists every tool the Lore server registers in Claude Code. You rarely call a tool by name: you ask Claude, and it picks the tool. The list helps you know what to ask for. For each tool's parameters and answer shape, see the [tool reference](https://github.com/re-cinq/lore/blob/main/docs/mcp-tools-reference.md).

## How to read the tables

| Column | Meaning |
| --- | --- |
| Runs on | **Lore API**: the tool sends an HTTPS request to your Lore API, which does the work. **Your computer**: the tool does its work in your own checkout. The Lore program on your computer holds no database, so every tool that reads or writes Lore's data goes to the API. |
| Cached | how long your computer keeps the answer in `~/.lore/cache/`. A write clears the cached reads it changes. See [the cache](/lore/use/connect-claude-code/#the-cache-on-your-computer). |
| Agents | **yes** when agents also get the tool, through Lore's MCP gateway. **laptop** when only the program on a developer's computer registers it. **no** when the gateway registers it but hides it from an agent: an agent calls the gateway with a token scoped to its own visit, and these tools answer for the whole organization or need more than that token grants. An agent whose token can only read is not offered the tools that write either. On the gateway a tool that takes a repository needs it named, because the gateway has no checkout to read it from. |

Every tool answers errors as text. Every tool that calls the Lore API answers that you are not signed in until you call `lore_sign_in`.

## Context

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_assemble_context` | builds one ordered, size-limited block of conventions, decisions, memories, facts and relationships for a task. Claude calls it first in every session | Lore API | 10 minutes | yes |
| `lore_search_context` | searches the documents Lore ingested (CLAUDE.md, ADRs, team docs, specs) by meaning and by keyword together, and returns the matching passages with their source | Lore API | no | yes |
| `lore_query_graph` | lists the relationships of one service, team or tool (uses, owns, depends on, replaced by), or the newest ones | Lore API | 10 minutes | yes |

## Memory

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_search_memory` | searches what the organization remembered and the facts extracted from it, by meaning and keyword, when you do not know a key | Lore API | 5 minutes | yes |
| `lore_read_memory` | reads one memory by its exact key, the latest version or its history | Lore API | 5 minutes | yes |
| `lore_list_memories` | lists the memory keys of a repository, newest first | Lore API | 5 minutes | yes |
| `lore_write_memory` | stores a memory under a key you choose, such as a decision or a session summary. A new version keeps the old ones | Lore API | no | yes |
| `lore_delete_memory` | hides a memory from reads, lists and searches. Its history is kept | Lore API | no | yes |
| `lore_write_episode` | stores raw text, such as a conversation or a review. Lore removes secrets from it, then extracts facts and relationships from it later | Lore API | no | yes |
| `lore_agent_stats` | an agent's memory count, facts, searches and recent episodes | Lore API | no | no |

When no Lore API address is set at all, the memory tools that read and write memories use files under `~/.lore/memory/` instead. `lore_write_episode` has no such fallback.

## Runs and tasks

A run is one execution of an assembly line on [the floor](https://re-cinq.github.io/floor/concepts/assembly-run/). A task is Lore's own record of a piece of work, such as an onboarding.

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_list_runs` | lists runs newest first, a page at a time, each with its line, status, repository and stages | Lore API | no | yes |
| `lore_get_run` | reads one run: its status, the graph it walked, each station visit with its outcome, and the Definition of Done progress | Lore API | no | yes |
| `lore_get_run_node_logs` | reads the log of one station visit, or its last lines | Lore API | no | yes |
| `lore_get_run_transcript` | reads the agent turns of a run, or the events of one visit | Lore API | no | yes |
| `lore_get_run_assets` | lists what a run produced: its bag items, a preview of each file, and the pull request's changed files | Lore API | no | yes |
| `lore_get_run_blob` | reads one file a run produced, up to 1 MiB of text | Lore API | a day | yes |
| `lore_retry_station` | runs one station of a run again. The floor reopens a finished or failed run to take it | Lore API | no | no |
| `lore_get_pipeline_status` | reads one task with its status and timeline | Lore API | no | laptop |
| `lore_list_pipeline_tasks` | lists tasks newest first, optionally by status | Lore API | no | laptop |
| `lore_list_task_group` | lists the tasks of one task group, with how many are done | Lore API | no | laptop |
| `lore_cancel_task` | cancels a task that is pending or running | Lore API | no | laptop |
| `lore_retry_task` | starts a new task from a failed one, linked to it | Lore API | no | laptop |
| `lore_get_task_logs` | reads a task's transcript, a page at a time | Lore API | a day, once the task finished | laptop |
| `lore_get_job_logs` | reads the log of one scheduled job run | Lore API | a day, once the job finished | laptop |

No tool creates a task. Code is implemented from a ticket in the backlog: see [Hand work to the implementation loop](/lore/use/implementation-loop/).

## Plans and backlog

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_plan_read` | reads a plan, every section with its blocks. The planning agent reads before it edits | Lore API | no | yes |
| `lore_plan_edit` | applies one edit to a plan. An edit to a block a person changed since the read is refused | Lore API | no | yes |
| `lore_next_ready_issue` | names the issue the implementation loop would start next in a repository, and why, without starting it | Lore API | no | yes |
| `lore_search_tickets` | searches a repository's open and closed issues by relevance. Call it before filing an issue, to find a duplicate or work already done | Lore API | no | yes |

## CI and pull requests

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_get_ci_failures` | what CI said about a branch: the commit it judged, the verdict, and each failed check with its annotations, failed steps and log tail. On a laptop the branch defaults to the one checked out | Lore API | no | yes |
| `lore_get_ci_job_log` | the end of one GitHub Actions job's log, optionally only the lines that contain a word | Lore API | no | yes |
| `lore_get_pr_status` | a pull request's state from GitHub: merged, closed, draft, checks failing, changes requested, approved or open, with its checks and reviews | Lore API | no | yes |

## Tests and spec links

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_list_tests` | runs the `list` command of your repository's `.lore/test-commands.yml` and returns its tests | Your computer | no | laptop |
| `lore_run_test` | runs one test with the `run` command of `.lore/test-commands.yml` and returns whether it passed and the lines it covered | Your computer | no | laptop |
| `lore-query-trace` | for each statement of a spec, the tests that validate it and the ones that drifted or failed | Lore API | 10 minutes | yes |
| `lore_explain_code` | explains a span of code in at most two paragraphs, from the spec statements linked to those lines. It answers "I don't know" when no statement links them | Lore API | no | yes |

`lore_list_tests` and `lore_run_test` are the only tools that run commands. They run in your checkout, and work without signing in.

## Repositories

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_list_repos` | lists every onboarded repository with its details and task count | Lore API | no | no |
| `lore_onboard_repo` | onboards a repository: Lore opens one pull request with its files. Refused when the repository is already onboarded or its onboarding is in flight, unless you ask to re-onboard. See [Onboard a repository](/lore/run/onboard/) | Lore API | no | no |
| `lore_ingest_files` | reads files from GitHub and makes them searchable at once, for example an ADR that just merged | Lore API | no | no |

## Usage

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_my_usage` | your own task count and tokens for today, 7 days and 30 days | Lore API | no | no |
| `lore_get_analytics` | the organization's model calls, tokens and tasks (total, succeeded, failed) for a period, by type | Lore API | no | no |

## Account and version

| Tool | What it does | Runs on | Cached | Agents |
| --- | --- | --- | --- | --- |
| `lore_sign_in` | signs you in: answers with a code and a link to confirm it | Lore API | no | laptop |
| `lore_sign_out` | ends your session in Lore and removes it from your computer | Lore API | no | laptop |
| `lore_versions` | which build of every part of Lore runs, and on a laptop whether your Lore program is the newest | Lore API | no | no |
| `lore_update` | for an install made from a checkout: pulls and rebuilds it, and reinstalls the VS Code extension. Claude calls it only after you agree, and you restart Claude Code after. An npx install updates itself at each session | Your computer | no | laptop |
