---
title: Pack layout reference
description: The files a Lore pack holds, what Lore reads, ignores and refuses, how a pack is applied and checked, and a repository's own pack in its .lore folder.
sidebar:
  order: 1
---

A pack is a git repository you own. Lore reads it and applies it over what Lore ships, so you can add instructions to a shipped agent, replace one, add agents of your own and define new assembly lines, without building a modified Lore image. This page is for the person who writes an organization's pack or a repository's `.lore/` folder. It lists the paths Lore reads, what it refuses, and how a pack reaches a running install.

One install reads one organization pack. Each onboarded repository can also carry a pack of its own, see [Repository packs](#repository-packs).

## Layout

The pack holds one folder per assembly line, named after the line, and an optional `skills/` folder for catalogue skills.

```text
acme-flow/
  assembly-line.yaml         a new assembly line
  agents/acme-worker.md      a full agent definition
code-review/
  assembly-line.yaml         your version of a shipped line (optional)
  agents/code-review.md      your version of a shipped agent
implementation-loop/
  agents/loop-dod.extra.md   text appended to a shipped agent's prompt
skills/
  acme-review.md             a catalogue skill of your own, or your version of a shipped one
lore-pack.yaml               the Lore releases the pack is written for (optional)
```

A line folder is a floor collection: Lore hands it to [the floor](https://re-cinq.github.io/floor/start/what-is-floor/), which reads and checks it. The formats are the floor's:

| File | Format |
| --- | --- |
| `<line>/assembly-line.yaml`, or the older name `pipeline.yaml` | [pipeline file](https://re-cinq.github.io/floor/specs/pipeline-file/) |
| `<line>/agents/<agent>.md` and `<line>/agents/<agent>.extra.md` | [agent file](https://re-cinq.github.io/floor/specs/agent-file/) |
| the folder as a whole, and what the floor refuses in it | [collection](https://re-cinq.github.io/floor/specs/collection/) |
| `${NAME}` in a setting | [placeholders](https://re-cinq.github.io/floor/specs/placeholders/) |

## Start from the template

[re-cinq/lore-assembly-lines](https://github.com/re-cinq/lore-assembly-lines) holds every shipped line, agent and catalogue skill in this layout. Lore generates it with `npm run pack:export -w apps/lore-api -- <dir>` on every merge to its main branch, and each Lore release tags it with the release's version. Nobody edits it by hand, so a pull request there is overwritten.

The template also holds `agent-skills/`, a reference copy of the skills baked into the MCP gateway, which Lore does not read from a pack, and a `floor-collection.yaml` that names Lore's host keys for the floor's own tools. Lore does not take its host keys from that file.

To bring a newer release into your pack, compare your pack with the template's tag of the release your install runs. Do not copy files out of a Lore checkout.

## What Lore reads, ignores and refuses

| Path | Lore |
| --- | --- |
| Files at the top of the repository | ignores them, except `lore-pack.yaml`. A README or a CI workflow is fine there |
| `docs/` and any folder whose name starts with a dot | ignores them |
| `<line>/assembly-line.yaml`, `<line>/pipeline.yaml`, `<line>/agents/*.md` | reads them as a floor collection |
| Any other `.md`, `.yml` or `.yaml` file inside a line folder | refuses it, so a misspelt `assembly-line.yml` or `agent/` folder shows instead of doing nothing |
| `skills/<name>.md` | reads it as a catalogue skill, see [Skills](#skills) |
| Any other `.md`, `.yml` or `.yaml` file under `skills/` | refuses it |
| Any other file under `skills/` | ignores it |
| `agent-skills/` | ignores everything in it |

`skills` and `agent-skills` are reserved names, never a line folder.

Each file is checked on its own. A refused file is recorded with its reason and the rest of the pack is still applied. The refused files and their reasons show on the Pack card of the organization's Settings page and are returned by `GET /api/pack`.

If the pack repository cannot be reached, Lore keeps what the floor already holds and records the error. An unreachable pack is never read as an empty one.

## What Lore adds to the floor's formats

- An `<agent>.extra.md` keeps Lore's later improvements: the shipped prompt still updates under your text. A full `<agent>.md` for a shipped agent replaces it, and you own the prompt from then on.
- A `${NAME}` placeholder in a setting is filled from lore-api's environment when Lore applies the pack. It is never filled into a prompt.
- An agent file may carry two keys of Lore's own, `execution_mode` and `review_required`. Lore passes them to the floor as host keys, which the floor accepts and leaves out of the agent's settings. Lore sets them itself, so a pack needs no `floor-collection.yaml` to allow them.
- A folder named like a shipped line replaces Lore's on the floor, and Lore's boot skips that line, so a restart never puts Lore's version back. Lore's later changes to that line do not reach you until you copy them. A station with the same name in two lines is one station on the floor, so if your version changes a station another shipped line uses, copy that line too.

A line that needs your own code uses a `kind: service` station. Lore runs none of your code. See [What a station service is](/lore/station-services/overview/). Your service reads and writes what Lore holds with `@re-cinq/lore-sdk`, as [the SDK](/lore/sdk/install/) shows.

## Skills

`skills/<name>.md` is a catalogue skill in the format of the shipped files in [libs/shared/src/agent-defaults/skills/](https://github.com/re-cinq/lore/blob/main/libs/shared/src/agent-defaults/skills/): optional frontmatter with `description` and `model`, a `# Title` heading, and a help block between `<!-- lore-help:begin -->` and `<!-- lore-help:end -->`.

| Rule | Otherwise |
| --- | --- |
| The name is lower-case letters, digits and hyphens | refused |
| The help block holds a `**Summary.**` line and a `**Usage:**` line | refused |
| A name Lore ships replaces that skill. Any other name adds a skill | |
| The skill is written only when its title, description, model or content differs from the catalogue's, and it keeps its Enabled flag | |

Two limits:

- A pack skill named like a skill baked into the MCP gateway image (`tdd-loop`, `lore-context` or `legacy-characterize`) reaches developer laptops but not agent pods, where the image's copy wins.
- A skill an administrator wrote by hand and the pack then takes over is deleted when the pack later drops it.

## The Lore releases a pack is written for

A line from a newer Lore can hand a station a file the running stations do not read. `lore-pack.yaml` at the top of the pack says which Lore releases its lines are written for, as a semver range:

```yaml
lore: ">=1.2.0"
```

When the pack is applied, Lore compares the range with the release it runs (`LORE_RELEASE`, which the install chart sets from the image tag).

| Case | What happens |
| --- | --- |
| The range is met | the pack is applied as usual |
| The range is not met | no new or changed line of the pack is applied. A pack line applied earlier stays on the floor as it was, and a shipped line stays Lore's. Every line file is listed among the refused files with a reason naming both versions, for example `the pack is written for Lore >=1.2.0 and this install runs v1.1.1: upgrade Lore before you pull these lines`. The pack's agents and skills are still applied |
| No `lore-pack.yaml`, or the install does not know its release (deployed by commit) | the pack is applied, and lore-api logs `[lore-api] pack:` with the reason it was not checked |

Upgrade Lore before you pull a newer line into your pack, and raise the range when you copy a line from a newer release.

## Removing a file undoes it

Each apply is compared with the previous one.

| You remove | What happens |
| --- | --- |
| An `.extra.md`, or a replacement of a shipped agent | the agent goes back to the shipped prompt |
| A new agent | the floor keeps its last definition. Archive it on the floor if you want it gone |
| A line folder | the line is archived on the floor, not deleted. Runs in progress finish |
| Your `assembly-line.yaml` of a shipped line | Lore's own line goes back on the floor |
| A `skills/<name>.md` | a shipped skill of that name is written back. A skill only the pack had is deleted from the catalogue |

A file that is still in the pack but refused keeps what the last apply set. Applying is idempotent: only a file whose content changed makes a new agent or line version.

## Agents and skills the pack manages are read-only

An agent the pack supplies cannot be edited as an organization default in the web UI or through `PUT /api/agent-definitions/{name}`: the write answers `409 {"error":"pack_managed"}`, and the Edit link is hidden. A skill the pack supplies is read-only the same way: `PUT` and `DELETE` on `/api/skill-definitions/{name}` answer `409 {"error":"pack_managed"}`, the Skills list shows "Managed by pack", and the skill page has no Save. Edit the file in the pack instead.

A per-repository override of the same agent stays editable and is kept when the pack updates the organization default. Once `LORE_PACK_REPO` is unset, nothing is pack-managed.

## When the pack is applied

- When lore-api starts.
- When a push reaches the configured branch of the pack repository.
- Every 15 minutes, as a catch-up for a push whose webhook never arrived.
- When an admin presses **Sync now** on the Pack card, or posts to `POST /api/pack/sync`.

Several lore-api replicas may get the same push. One takes a lease and applies, and the others skip.

## Configure the pack

In the values of the `lore-install` chart, set the pack on both lore-api and the stations service, under `lore-platform`. The stations service listens for the push.

```yaml
lore-platform:
  lore-api:
    env:
      LORE_PACK_REPO: acme/lore-pack   # owner/name; empty means no pack
      LORE_PACK_REF: main              # branch or tag; empty means the default branch
    commitAuthor:
      name: Acme Agent
      email: agent@acme.example
  lore-stations:
    env:
      LORE_PACK_REPO: acme/lore-pack
      LORE_PACK_REF: main
```

`commitAuthor` is the name and email on the commits your agents make. It replaces the default identity without a prompt edit.

The pack is read through the GitHub App Lore already uses, on the host in `GITHUB_HOST`. The App must be installed on the pack repository with read access to its contents. A repository the App cannot see is reported as an unreachable pack.

## Check the pack before you merge it

The linter applies the checks on this page to a local directory, with no floor and no network:

```bash
npm run pack:lint -w apps/lore-api -- /path/to/pack
```

It runs the floor's collection checks with Lore's shipped agents and host keys, and Lore's skill checks. Each `${NAME}` is filled with a stand-in value, because your install's environment is not there.

| Exit code | Meaning |
| --- | --- |
| 0 | nothing refused. It prints `pack ok:` and the counts |
| 1 | a file is refused. It prints each one with its reason |
| 2 | no directory was given |

In your pack repository's CI, with a checkout of Lore beside it at the tag of the release your install runs:

```yaml
name: pack-lint
on: [pull_request]
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          path: pack
      - uses: actions/checkout@v4
        with:
          repository: re-cinq/lore
          ref: vX.Y.Z          # the tag of the Lore release your install runs
          path: lore
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
        working-directory: lore
      - run: npm run build -w @re-cinq/lore-shared && npm run build -w @re-cinq/lore-assembly-lines
        working-directory: lore
      - run: npm run pack:lint -w apps/lore-api -- "$GITHUB_WORKSPACE/pack"
        working-directory: lore
```

`npm ci` does not build the workspace libraries the linter imports, so the workflow builds them first. To also try your lines in the floor's own tools, see the floor's [Lint and preview a collection on every pull request](https://re-cinq.github.io/floor/tutorials/check-a-pack-on-every-pull-request/).

## Repository packs

A repository can change Lore's agents for itself by committing a `.lore/` folder to its default branch. Lore reads it at the head of the default branch, over what Lore ships and the organization pack:

```text
what Lore ships  <  the organization pack  <  the repository's .lore/ folder
```

### Layout of `.lore/`

| Path | What it is | Applied |
| --- | --- | --- |
| `.lore/agents/<name>.md` | an agent file that holds only the settings and prompt it changes. The rest comes from the layers below | yes, as the repository's override of that agent on the floor |
| `.lore/agents/<name>.extra.md` | text appended to the prompt of an agent the layers below supply | yes, as the repository's override |
| `.lore/agents/<name>.md` for an agent no layer below supplies | an agent of this repository alone | no: read and checked only |
| `.lore/lines/<line>/assembly-line.yaml` and `.lore/lines/<line>/agents/<name>.md` | a line of this repository, in the floor's formats | no: read and checked only |
| `.lore/skills/<name>.md` | a catalogue skill, in the format above | no: read and checked only |

Only the repository's runs use its overrides. Other files under `.lore/`, such as `.lore/test-commands.yml`, keep their own meaning.

A repository pack refuses:

- any other `.md`, `.yml` or `.yaml` path under `.lore/agents/` or `.lore/lines/`,
- a line named `skills`, `agent-skills` or `docs`,
- a `${NAME}` placeholder, because a repository file cannot read Lore's environment. Write the value itself.
- an `.extra.md` for an agent the same folder already replaces in full.

### When it is applied

| Trigger | What happens |
| --- | --- |
| A push to the repository's default branch | the stations service asks lore-api to apply the folder |
| The 15-minute pack tick | every onboarded repository's folder is applied again if its head moved |
| `POST /api/repos/{owner}/{repo}/pack/sync` | applies it now. Needs the `admin` scope and admin on the repository |

Nothing is written when the head commit and the layers below are unchanged. Lore removes only the overrides it applied itself: an override that someone saved on the repository's Agents tab for an agent the folder does not name stays. An override for an agent the folder does name is replaced on the next apply. A refused file keeps the override the last apply set. One lore-api replica applies a repository at a time.

### The `lore/pack` check

Every pull request that is opened, reopened or pushed to and that changes a file under `.lore/agents/`, `.lore/skills/` or `.lore/lines/` gets a `lore/pack` check run. Lore lints the whole folder at the pull request's head against the layers below. The check fails with each refused file and its reason, or passes with the number of agents, skills and lines it accepts. Nothing of a pull request reaches the floor before it merges. A file refused at merge is skipped.
