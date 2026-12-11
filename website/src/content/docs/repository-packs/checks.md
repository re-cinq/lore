---
title: The pack check and ownership
description: The lore/pack check on pull requests that change .lore, what it reports and what happens to refused files, the CODEOWNERS entries onboarding adds, and where to read the last apply.
sidebar:
  order: 5
  label: Check and ownership
---

The review of a pull request is the guard on a repository pack. Lore checks the files' shape on the pull request, and the repository's code owners decide whether the change is a good one. Lore never judges whether a prompt is a good one.

## The `lore/pack` check

A pull request that changes a file under `.lore/agents/`, `.lore/skills/` or `.lore/lines/` gets a check run named `lore/pack` on its head commit. Lore adds it when the pull request is opened, reopened or pushed to. A pull request that changes no such file, for example one that only edits `.lore/test-commands.yml`, gets no check.

The check lints the whole folder at the pull request's head, not only the files the pull request changes, because one file can break another: an agent file removed in one place can leave a line naming nothing. It reads the files over what Lore ships with the organization pack's current head on top.

When every file is accepted, the check passes with the counts:

```text
Lore accepts every file of `.lore/` at this commit: 2 agents, 1 skill, 1 line.
```

The agents count every agent the folder sets, in `.lore/agents/` and in line folders, overrides, extensions and new agents alike. The lines count new lines and replacements.

When a file is refused, the check fails and lists each refused file with its reason, in path order:

```text
Lore refuses 1 file of `.lore/` at this commit. A refused file is skipped when the pull request merges.

- `.lore/agents/code-review.md`: code-review.md: ✖ Unrecognized key: "modle"
```

A file that could not be read is listed the same way.

### What the check does not catch

The check reads text and asks the floor nothing. A line that names a station the floor does not hold passes the check and is refused when Lore applies the folder after the merge. Read the **Last sync of .lore** card after a merge that adds or changes a line.

Nothing of a pull request is applied before it merges. The check is not required unless your branch rules require it. To keep refused files out of the default branch, make `lore/pack` a required status check.

### A refused file after the merge

A file refused when Lore applies the default branch is skipped, and the rest of the folder is applied. What the last good apply set for that file stays: an agent keeps its override, a skill keeps its row, and a line stays on the floor. The refused file and its reason show on the Agents tab until a later commit fixes it.

## Who can change the folder

A change to `.lore/` changes what the repository's agent pods run: their prompt, model, image, MCP servers and environment. Put the folders under your code owners.

The onboarding pull request adds an entry to the repository's CODEOWNERS file for each of `.lore/agents/`, `.lore/skills/` and `.lore/lines/` that no row owns yet. It gives them to the owners of `CLAUDE.md`, under a comment line:

```text
# Lore reads these folders at the default branch: a change to them changes what this repository's agents run.
.lore/agents/ @acme/leads
.lore/skills/ @acme/leads
.lore/lines/ @acme/leads
```

| Case | What onboarding does |
| --- | --- |
| The repository has a CODEOWNERS file and `CLAUDE.md` has an owner | adds the folders no row owns yet, in the first file GitHub reads: `.github/CODEOWNERS`, then `CODEOWNERS`, then `docs/CODEOWNERS` |
| Rows already own the three folders, a `*` row for example | adds nothing |
| The repository has no CODEOWNERS file, or no row owns `CLAUDE.md` | adds nothing. Add the entries yourself |

**Update setup**, which onboards the repository again, adds the entries to a repository onboarded before they existed.

With the entries in place, the auto-merge loop never merges a pull request that changes the folder by itself, as for any CODEOWNERS path: it waits for a code owner. A change of `image` needs no second approval beyond that review. The repository's branch rules decide who can merge it.

## Where to read the last apply

| Where | What it shows |
| --- | --- |
| The repository's **Agents** tab, card **Last sync of .lore** | the commit applied and when, the counts of agents, skills and lines, the last error, and each refused file with its reason |
| The repository's **Agents** tab, beside each value | the layer that set it, linked to its file. See [Agents](/lore/repository-packs/agents/#see-where-each-value-comes-from) |
| The repository's **Lines** tab | the lines the last apply holds, with their floor ids |
| `GET /api/repos/{owner}/{repo}/pack` | the same as the Agents tab, at `read` on the repository |

Lore keeps one record per repository, the last apply. A later apply replaces it.
