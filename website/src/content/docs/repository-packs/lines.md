---
title: Add or replace a line for one repository
description: Add an assembly line of the repository's own in .lore/lines and start it from the Lines tab, or replace a shipped or organization line for that repository's runs, and what a replacement must keep.
sidebar:
  order: 4
  label: Lines
---

A folder under `.lore/lines/` holds one assembly line. Its file is `.lore/lines/<line>/assembly-line.yaml`, a floor [pipeline file](https://re-cinq.github.io/floor/specs/pipeline-file/), and its agent files sit beside it in `.lore/lines/<line>/agents/<name>.md`. Give the line the folder's name as its `line.id`. The older file name `pipeline.yaml`, which the organization pack still reads, is refused here.

What the folder is depends on its name:

| The folder is named | It is |
| --- | --- |
| like no shipped or organization pack line | a new line of the repository |
| like a shipped or organization pack line, such as `code-review` | the repository's own version of that line, which replaces it for the repository's runs |

`skills`, `agent-skills` and `docs` are not line names.

## Add a line

A new line is put on the floor under an id that names the repository, so two repositories can each have a line called `triage-experiment`. The id is the owner, the repository and the line, lower-cased and joined by hyphens:

| Repository and line | Floor id |
| --- | --- |
| `acme/widgets`, `todo-report` | `acme-widgets-todo-report` |
| `acme/My.Repo`, `triage` | `acme-my-d-repo-triage` |

A `.` is spelled `-d-`, a `_` is spelled `-u-`, and any other character outside `a-z`, `0-9` and `-` becomes a hyphen. A station the file declares gets the id `<line id>-<station>`, and an agent new to the repository `<owner>-<repo>-<name>`. An agent the layers below supply and a station the floor already holds keep the name the file gives them, a pinned `name@hash` included. You write the short names; Lore writes the ids.

A line may name:

- stations its file declares under `stations:`, and stations the floor already holds,
- agents of the repository's `.lore/agents/` or of a line folder, and agents the organization pack or Lore supplies.

Declare `started_by` among the line's `args`, with `kind: value`: Lore adds that start item to every start it makes. A line that works on the repository declares a `repo` arg with `kind: git`, and a start from the Lines tab gives it the repository at its default branch. One arg carries `subject: true`, or the pack check refuses the file: the floor runs one open run per subject, so `repo` as the subject means one run of the line at a time for the repository, and `started_by` means one per person. The example on [What a repository pack is](/lore/repository-packs/#a-complete-example) is a whole line.

### What a new line cannot carry

| In the file | Refused because |
| --- | --- |
| `schedules:` | the floor would act on it for every repository, and no Lore loop, tick or event starts a repository line |
| `archive:` | the same |
| `start.on:` | the same |
| a station the file does not declare and the floor does not hold | there is nothing to run |
| an agent nothing supplies | there is nothing to run |
| `${NAME}` | it would read Lore's own environment. Write the value itself |

A refused line refuses only itself. The folder's other lines, agents and skills are applied.

## Start a line

A new line runs only when someone starts it. No Lore loop, tick or event starts a repository line.

- **From the web UI.** The repository's **Lines** tab lists the lines its last apply holds, each with its floor id and a **Start** button. Starting needs `write` on the repository. The button shows that it is starting, cannot be pressed twice, and opens the run. The run is recorded with you as the person who started it.
- **From the API.** `POST /api/repos/{owner}/{repo}/lines/{line}/start` starts it, at `write` on the repository, and answers the run id. `{line}` is the short name or the floor id. `GET /api/repos/{owner}/{repo}/lines` lists the lines, at `read`.
- **From your own service.** The line-start route starts a repository line for an issue of that repository only. A line of another repository is refused with `403 line_not_allowed`. See [Start a line from your service](/lore/station-services/start-a-line/).

A line the last apply does not list is refused with 404, and nothing starts.

## Replace a shipped or organization line

A folder named like a line of the layers below holds the repository's version of it. Lore puts it on the floor under the line's own id as that repository's version. The floor runs it for the repository's runs, and every other repository keeps the floor-wide line. Lore's loops and events start the line as before, so the repository's version runs wherever Lore would have run the line. Upgrading a run of the repository offers the repository's version.

Stations the file declares, and agents new to the repository, get the repository's ids as in a new line. Files the line carries under `line.files` are stored on the floor with the version.

A replacement is refused, naming its file, when:

- it carries `schedules:`, `archive:` or `start.on:`, because the floor would act on them for every repository,
- it names a station or agent nothing supplies,
- the floor holds no floor-wide version of the line to replace,
- it leaves out a station that Lore answers, or starts a run at, by name.

These are the stations a replacement must keep:

| Line | Stations it must keep |
| --- | --- |
| `onboard` | `await-ci` |
| `implementation-loop` | `await-ci`, `await-pr`, `sync-pr` |
| `spec-upkeep` | `await-ci` |
| `auto-merge` | `await-merge` |
| `issue-triage` | `human-gate` |
| `plan-create` | `analyze` |
| `plan-refine` | `analyze`, `plan-pass-end` |
| `plan-validate` | `validate`, `plan-findings` |
| `plan-prototype` | `sketch`, `sketch-pass-end` |
| `plan-approve` | `analyse-specs`, `open-spec-pr`, `merged`, `rework`, `plan-handback` |

Every other shipped line, `code-review` among them, has no station Lore answers by name.

Copy the line from the [template pack](https://github.com/re-cinq/lore-assembly-lines) at the tag of the release your install runs, and change it from there. Lore's later changes to the line do not reach the repository until you copy them.

## Agent files in a line folder

An agent file in `.lore/lines/<line>/agents/` follows the rules of [Agents](/lore/repository-packs/agents/). Keep a new agent there when only that line uses it.

A file there named like an agent of the layers below overrides that agent for every run of the repository, not only for the line. One file sets an agent: a second file that names it, in `.lore/agents/` or in another line folder, is refused.

## Remove a line

Delete the folder. On the next apply:

| You removed | What happens |
| --- | --- |
| a new line | the line is archived on the floor, then the stations its file declared, then the agents new to the repository that no remaining line names |
| a replacement | only the repository's version is archived. The repository's next runs use the floor-wide line again |

Nothing is deleted, so every version stays readable on the floor. A run already started finishes on the version it started with. While a line has open runs the floor refuses to archive it: the line stays listed, with its stations and agents, and a later apply archives it.

A line whose file is refused now stays on the floor and stays listed, as the last good apply left it.
