---
title: What a repository pack is
description: A repository's .lore folder changes Lore's agents, skills and assembly lines for that repository alone. The layers, what a repository can set, when Lore applies it, and a complete example.
sidebar:
  order: 1
  label: Overview
---

A repository can change how Lore works for it by committing files to a `.lore/` folder on its default branch. The folder is the repository's own pack. It uses the formats of the [organization pack](/lore/packs/layout/), and it changes only that repository's runs.

A change to the folder is a pull request like any other. Your team reviews it, git keeps its history, and Lore applies it once it reaches the default branch.

## The layers

Each value an agent, skill or line has comes from the highest layer that sets it:

```text
what Lore ships  <  the organization pack  <  the repository's .lore/ folder
```

A repository file wins over both layers below for runs of that repository. Every other repository keeps what the layers below say. A file you remove takes its values away again, and the layers below apply.

## What a repository can set

| Path | What it does | Page |
| --- | --- | --- |
| `.lore/agents/<name>.md` | overrides an agent the layers below supply, or adds an agent of the repository's own | [Agents](/lore/repository-packs/agents/) |
| `.lore/agents/<name>.extra.md` | appends text to the prompt of an agent the layers below supply | [Agents](/lore/repository-packs/agents/) |
| `.lore/skills/<name>.md` | replaces a catalogue skill for the repository's runs, or adds a skill of its own | [Skills](/lore/repository-packs/skills/) |
| `.lore/lines/<line>/assembly-line.yaml` | adds a line of the repository's own, or replaces a shipped or organization line for the repository | [Lines](/lore/repository-packs/lines/) |
| `.lore/lines/<line>/agents/<name>.md` | an agent file kept beside the line that uses it | [Lines](/lore/repository-packs/lines/) |

Other files under `.lore/`, such as `.lore/test-commands.yml`, `.lore/dod.md` and `.lore/ingest.yml`, keep their own meaning and are not pack files. Any other `.md`, `.yml` or `.yaml` file under `.lore/agents/`, `.lore/skills/` or `.lore/lines/` is refused, so a misspelt path shows instead of doing nothing.

## When Lore applies it

Lore reads the folder only at the head of the default branch. Nothing on a pull request's branch, or on any other branch, is applied. A pull request therefore cannot change the agent or the line that reviews or merges it.

| Trigger | What happens |
| --- | --- |
| A push to the default branch of an onboarded repository | the stations service asks lore-api to apply the folder |
| Every 15 minutes, after the organization pack's own catch-up | every onboarded repository's folder is applied again |
| `POST /api/repos/{owner}/{repo}/pack/sync` | applies it now. Needs the `admin` scope and admin on the repository |

An apply at the same head commit, with the same Lore build and the same organization pack commit, answers `unchanged` and writes nothing. A new Lore build or a new organization pack commit applies every repository again, so an `.extra.md` follows a changed prompt below it.

Each file is checked on its own. A refused file is skipped with its reason, and the rest of the folder is applied. What the last good apply set for that file stays. A repository Lore cannot read keeps what it has, and the error shows on the repository's Agents tab.

## A complete example

This folder in `acme/widgets` runs the code review on another model, replaces the `typescript-strict` skill with the team's own rules, and adds a line that lists the repository's TODO comments.

```text
.lore/
  agents/
    code-review.md
  skills/
    typescript-strict.md
  lines/
    todo-report/
      assembly-line.yaml
      agents/
        todo-reporter.md
```

`.lore/agents/code-review.md` sets the model and nothing else. The image, timeout, configuration and prompt come from the layers below:

```markdown
---
model: claude-opus-5-5
---
```

`.lore/skills/typescript-strict.md` is a catalogue skill. Every agent that lists `typescript-strict`, such as the implementation loop's `loop-tdd-round`, gets this text in runs of `acme/widgets`:

```markdown
---
description: The TypeScript rules of acme/widgets.
---
# TypeScript in acme/widgets

Turn on every strict flag. Parse input at the edge with zod and pass typed values inward.
Never use `any`. Name a type after what it holds, not where it is used.

<!-- lore-help:begin -->
**Summary.** The TypeScript rules of acme/widgets.
**Usage:** `/typescript-strict`
<!-- lore-help:end -->
```

`.lore/lines/todo-report/assembly-line.yaml` is a floor pipeline file with one agent station:

```yaml
line:
  id: todo-report
  entry: report
  exit: done
  args:
    started_by:
      kind: value
    repo:
      kind: git
      subject: true
  nodes:
    - id: report
      station: report
      bind:
        target: repo
    - id: done
  edges:
    - from: report
      to: done
      on: success
stations:
  report:
    description: Lists the TODO comments on the default branch.
    kind: agent
    agent_definition: todo-reporter
    conversation: new
    outcomes:
      - success
    result_required: true
    needs:
      - name: target
        kind: git
        path: target
    produces: []
```

`.lore/lines/todo-report/agents/todo-reporter.md` is an agent no layer below supplies, so it holds a prompt, an image and `timeout_minutes`:

```markdown
---
image: ghcr.io/re-cinq/lore-agent:vX.Y.Z
timeout_minutes: 20
---
The repository is checked out for you. List every TODO and FIXME comment in it,
grouped by file, each with its line number and the comment's text. Answer with
the list as your result.
```

Replace `vX.Y.Z` with the agent image your install runs. The repository's Agents tab shows it for every agent.

The pull request that adds this folder gets a passed `lore/pack` check that reads `2 agents, 1 skill, 1 line`: `code-review` and `todo-reporter` are the two agents. See [The pack check and ownership](/lore/repository-packs/checks/). Once it merges, the Lines tab of `acme/widgets` lists `todo-report` with a **Start** button.
