---
title: Connect Claude Code to Lore
description: Install Lore on a developer's computer, sign in, and get your organization's conventions, decisions and memory in every Claude Code session.
sidebar:
  order: 1
---

This page is for a developer whose organization already runs Lore. When you finish, Claude Code in any repository Lore knows reads that repository's conventions, architecture decisions and the memory earlier sessions and runs left, and can read Lore's runs, CI results and backlog for you.

You need the address of your Lore API from whoever runs the install, for example `https://lore-api.example.com`. If nobody runs Lore yet, start at [Pick your case](/lore/install/).

## Before you start

| You need | Why |
| --- | --- |
| Node.js 22 or newer, with `npm` and `npx` | the Lore program on your computer runs on Node |
| `git` | Lore reads which repository you are in from its git remote, and stores the API address in git config |
| Claude Code (the `claude` command) | the installer registers Lore with it |
| macOS or Linux | the installer and the hooks are shell scripts |

## Install with npx

Run one command:

```bash
npx -y @re-cinq/lore-mcp@latest setup
```

Setup checks the tools above, then asks for the Lore API address. It takes the address from the `LORE_API_URL` environment variable or from `git config --global lore.api-url` when one is set, asks on the terminal otherwise, and stops with an error when it gets none. It accepts an `https://` address, or `http://localhost` for a Lore running on your own computer, and stores it in `git config --global lore.api-url` so the next setup does not ask again.

Then it:

- copies its hook and status line scripts to `~/.lore/bin/` and Lore's skills to `~/.claude/skills/`
- registers the Lore server with Claude Code for every repository (user scope, under the name `lore-context`)
- adds Lore's hooks and status line to `~/.claude/settings.json`
- installs the Lore VS Code extension when `code`, `code-insiders`, `cursor` or `codium` is on your `PATH`

It ends with `[lore] Setup complete. Restart Claude Code, then sign in with the lore_sign_in tool.`

Claude Code starts the newest release of the package at each session, so you do not update it by hand. When npm does not answer, it starts the release npm already has on your computer.

### Install from a checkout instead

If you work on Lore itself, or cannot reach npm, bundle the package in a clone of the repository and register that checkout with `setup --local`:

```bash
git clone git@github.com:re-cinq/lore.git
cd lore
npm ci --ignore-scripts
npm run prepack -w @re-cinq/lore-mcp
node apps/mcp-server/dist/index.js setup --local .
```

`setup --local <checkout>` registers Node with `<checkout>/apps/mcp-server/dist/index.js` instead of the `npx` launcher, and still installs the scripts, skills, hooks and VS Code extension and stores `lore.api-url` and `lore.team` in `git config --global` (`scripts/install.sh` forwards straight to `npx -y @re-cinq/lore-mcp@latest setup`). To update an install made from a checkout, pull, run `npm run prepack -w @re-cinq/lore-mcp` and `node apps/mcp-server/dist/index.js setup --local .` again, and restart Claude Code.

## Sign in

No token goes into git config or into an environment variable. Restart Claude Code, then ask it to sign you in to Lore:

```text
sign me in to Lore
```

Claude calls the `lore_sign_in` tool, which answers with a code and a link. Open the link in your browser, sign in to Lore there if it asks, and confirm the code. The Lore program then signs in by itself. It keeps the session in your system keychain where it can, otherwise in `~/.lore/session.json`.

Until you sign in, every Lore tool that reads or writes Lore answers that you are not signed in. `lore_sign_out` ends the session.

## Check that it works

Open Claude Code in a repository your organization has onboarded and ask a question about it:

```text
how do we handle database migrations in this repo?
```

Claude calls `lore_assemble_context` first and answers from your conventions and decisions. To check what is connected, ask for `/lore-help`: it explains what Lore is, how a session goes, and which Lore skill or tool fits the job in front of you. `/lore-help <skill>` gives one skill's full entry.

A repository Lore does not know yet gets no context of its own. See [Onboard a repository](/lore/run/onboard/), or ask Claude to "onboard your-org/your-repo to Lore", which needs `write` on that repository.

## How a session uses Lore

The Lore server tells Claude Code how to use it at the start of every session. A session goes in this order:

1. **First, `lore_assemble_context`** with a query that describes the task. It returns one ordered block of conventions, decisions, memories, facts and relationships.
2. **Before planning or building, `lore_search_memory`**, with several queries, to find whether the problem was solved before. One empty search does not mean nothing exists.
3. **During the work, `lore_search_context`** for patterns and history, `lore_query_graph` for relationships between services, teams and tools, and `lore_get_run` with `lore_get_run_node_logs` for the state of an assembly-line run.
4. **Before the session ends, `lore_write_memory`** with a summary of decisions, corrections and anything that surprised you, under a key like `session-summary/{repo}/{date}`, and `lore_write_episode` with the raw observations. Lore extracts facts from the episode for later sessions, yours and your colleagues'.

You do not call these yourself. You talk to Claude, and it calls them. The full list is on [Tools](/lore/use/tools/).

## What runs on your computer and what runs in Lore

The program on your computer is small. It speaks MCP, the protocol Claude Code uses for tools, over standard input and output, and forwards every read and write to the Lore API over HTTPS. It holds no database. The Lore API is a plain authenticated web API, not a second MCP server. [ADR-032](https://github.com/re-cinq/lore/blob/main/adrs/ADR-032-split-local-remote-api.md) explains the split.

Two things stay on your computer:

- **Which repository you are in.** The program reads it from the git remote of your working directory and asks Lore for that repository's context.
- **Running your project's tests.** `lore_list_tests` and `lore_run_test` run the commands in your repository's `.lore/test-commands.yml` in your own checkout. Lore's servers never run them.

The work of the assembly lines, such as implementing a ticket or reviewing a pull request, runs in your organization's cluster, never on your computer and never on your own Claude subscription.

### The cache on your computer

The program keeps recent answers in `~/.lore/cache/`, so a repeated question is answered at once:

| Read | Kept for |
| --- | --- |
| `lore_assemble_context`, `lore_query_graph`, `lore-query-trace` | 10 minutes |
| `lore_read_memory`, `lore_list_memories`, `lore_search_memory` | 5 minutes |
| `lore_get_task_logs` and `lore_get_job_logs` of a finished task or job, `lore_get_run_blob` | a day |

When the Lore API cannot be reached, a cached answer is served even when it is older than that, marked `lore-cache: STALE` with its age. A write never goes through the cache, and it clears the cached reads it changes, so you never read your own change stale. Set `LORE_CACHE_ENABLED=false` in the server's environment to turn the cache off.

The memory tools have one more fallback: when no Lore API address is set at all, they read and write files under `~/.lore/memory/`. With an address set, a refused write is reported, never written to disk instead.

## Where to go next

- [Tools](/lore/use/tools/): every tool Claude Code gets, where it runs and what is cached.
- [Hand work to the implementation loop](/lore/use/implementation-loop/): turn a GitHub issue into a pull request.
- [Plan a feature](/lore/use/plan-a-feature/): write a plan with the planning agent and get it filed as tickets.
