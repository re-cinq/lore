# Pack layout reference

A pack is a git repository you own. Lore reads it and applies it on top of what Lore ships, so you can add instructions to a shipped agent, replace one, add agents of your own, and define whole new assembly lines, without building a modified Lore image. This page describes the layout Lore expects, what it refuses, and how the pack reaches a running install.

One install reads one pack.

## Layout

The pack holds one folder per assembly line, and the folder name is the line name, plus an optional `skills/` folder for catalogue skills.

```
acme-flow/
  assembly-line.yaml         a new assembly line (optional)
  agents/acme-worker.md      a full agent definition
code-review/
  assembly-line.yaml         your version of a shipped line (optional)
  agents/code-review.md      your version of a shipped agent
implementation-loop/
  agents/loop-dod.extra.md   text appended to a shipped agent's prompt
skills/
  acme-review.md             a catalogue skill of your own, or your version of a shipped one
lore-pack.yaml               the Lore release the pack is written for (optional)
```

The template [re-cinq/lore-assembly-lines](https://github.com/re-cinq/lore-assembly-lines) holds every shipped pipeline, agent and catalogue skill in this layout, with `skills/<name>.md` for a skill and `agent-skills/` as a reference copy Lore does not read from a pack. Lore generates it: every merge to Lore's main writes it, and each release tags it with the release's version. Nobody edits it by hand, so a pull request there is overwritten. To bring a newer release into your own pack, compare with the tag of your release; do not copy files out of a Lore checkout.

Files at the top of the repository, under `docs/` and under a folder whose name starts with a dot are ignored, so a README or a CI workflow is fine. Inside a line folder, a markdown or YAML file at any other path is refused, so a misspelt `assembly-line.yml` or `agent/` folder shows up instead of quietly doing nothing.

### Lines and agents

A line folder is a floor collection: `assembly-line.yaml` (or the older `pipeline.yaml`), `agents/<agent>.md` for a full definition and `agents/<agent>.extra.md` for text appended to a shipped agent's prompt. Floor reads and checks them; the format, every frontmatter key and every refusal are in floor's [agent file reference](https://re-cinq.github.io/floor/specs/agent-file/) and the [floor-pipeline README](https://github.com/re-cinq/floor/tree/main/packages/pipeline#readme). Lore passes floor its shipped agents and lines, and two keys of its own, `execution_mode` and `review_required`, which the pack's `floor-collection.yaml` names under `host_keys`.

What Lore adds on top:

- An `.extra.md` keeps later Lore improvements: the shipped prompt still updates under your text. A full `<agent>.md` for a shipped agent replaces it, and you own the prompt from then on.
- A setting may name an install environment variable as `${NAME}`; Lore fills it in when it applies the pack, never into a prompt.
- A folder named like a shipped line replaces Lore's on the floor, and Lore's boot skips it, so a restart never puts Lore's version back. Lore's later changes to that line do not reach you until you copy them. A station with the same name in two lines is one station on the floor, so if your version changes a station another shipped line uses, copy that line too.

A pipeline that needs your own code uses a `kind: service` station. Lore runs none of your code; see [A custom stations service](#a-custom-stations-service).

## Refusals

Each file is checked on its own. A refused file is recorded with its reason and the rest of the pack is still applied. Floor's reference lists what it refuses in a line folder. Lore adds the `skills/` refusals below.

The refused files and their reasons show on the Pack card of the Settings page and are stored with the last sync in the `pack.sync` setting, which `GET /api/pack` returns.

If the pack repository cannot be reached, Lore keeps what the floor already holds and records the error. An unreachable pack is never read as an empty one.

## The Lore release a pack is written for

A line from a newer Lore can hand a station a file the running stations do not read. `lore-pack.yaml` at the top of the pack says which Lore releases its lines are written for, as a semver range:

```yaml
lore: ">=1.2.0"
```

When the pack is applied, Lore compares the range with the release it runs (`LORE_RELEASE`, which the install chart sets from the image tag):

- The range is met: the pack is applied as usual.
- The range is not met: none of the pack's lines is applied, and Lore's shipped lines stay on the floor. Every line file is listed among the refused files with a reason that names both versions, for example `the pack is written for Lore >=1.2.0 and this install runs v1.1.1: upgrade Lore before you pull these lines`. The pack's agents and skills are still applied.
- The pack has no `lore-pack.yaml`, or the install does not know its release (an install deployed by commit): the pack is applied, and lore-api logs `[lore-api] pack:` with the reason it was not checked.

Upgrade Lore before you pull a newer line into your pack: compare with the template's tag of the release you run, and raise the range when you copy a line from a newer one.

## Removal

Applying a pack is a comparison with the previous apply, so removing a file undoes it.

- Remove an `.extra.md` or a replacement of a shipped agent, and the agent goes back to the shipped prompt.
- Remove a new agent and the floor keeps its last definition; archive it on the floor if you want it gone.
- Remove a pipeline folder and the pipeline is archived on the floor, not deleted. Runs in progress finish.
- Remove your `assembly-line.yaml` of a shipped line and Lore's own line goes back on the floor.
- Remove a `skills/<name>.md` and, if Lore ships a skill of that name, the shipped skill is written back; if only the pack had it, the skill is deleted from the catalogue. A file that is still in the pack but refused keeps the skill the last sync applied.

Applying is idempotent: only a file whose content changed produces a new agent or pipeline version.

## Skills

`skills/<name>.md` is a catalogue skill in the format of the shipped files in `libs/shared/src/agent-defaults/skills/`: optional frontmatter with `description` and `model`, a `# Title` heading, and the lore-help block between `<!-- lore-help:begin -->` and `<!-- lore-help:end -->`. A name Lore ships replaces that skill; any other name adds a skill. The skill is written to the organisation catalogue only when its title, description, model or content differs from what is there, and the row keeps its Enabled flag.

`skills` and `agent-skills` are reserved folder names, never a line folder; floor leaves both to Lore. Inside `skills/` only `<name>.md` is read; any other path is refused, as is a name that is not lower-case letters, digits and hyphens, or a file without a lore-help block holding a `**Summary.**` and a `**Usage:**` line. Everything under `agent-skills/` is ignored.

Two limits to know:

- A pack skill named like a skill baked into the gateway image (`tdd-loop`, `lore-context` or `legacy-characterize`, under `apps/mcp-server/agent-skills/skills/`) reaches developer laptops but not agent pods, where the image's copy wins.
- A skill an administrator wrote by hand and the pack then takes over is deleted when the pack later drops it, as an agent is.

## Agents and skills the pack manages are read-only

An agent the pack supplies cannot be edited as an organisation default in the web UI or through `PUT /api/agent-definitions/{name}`: the write answers `409 {"error":"pack_managed"}`, and the Edit link is hidden. Edit the file in the pack instead. A skill the pack supplies is read-only the same way: `PUT` and `DELETE` on `/api/skill-definitions/{name}` answer `409 {"error":"pack_managed"}`, the Skills list shows "Managed by pack", and the skill page has no Save. Once `LORE_PACK_REPO` is unset nothing is pack-managed. A per-repository override of the same agent stays editable and is kept when the pack updates the organisation default.

## When the pack is applied

- When lore-api starts.
- When a push reaches the configured branch of the pack repository.
- Every 15 minutes, as a catch-up.
- When an admin chooses Sync now on the Pack card, or posts to `POST /api/pack/sync`.

Several Lore replicas may receive the same push. One takes a lease and applies; the others skip.

## Configuration

In the Helm values of the umbrella chart, set the pack on both lore-api and the stations service, since the stations service listens for the push:

```yaml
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

The pack is read through the GitHub integration Lore already uses, on the host in `GITHUB_HOST`. The Lore GitHub App must be installed on the pack repository, with read access to its contents. A repository the App cannot see is reported as an unreachable pack.

## Check the pack before merging it

The linter applies exactly the checks above to a local directory. It needs no floor and no network.

```
npm run pack:lint -w apps/lore-api -- /path/to/pack
```

It runs floor's collection checks with Lore's shipped catalog and host keys, plus Lore's skill checks. It prints each refused file with its reason, exits 1 when any file is refused and 0 otherwise. In your pack repository's CI, with a checkout of Lore beside it:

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
          ref: v1.0.5          # the Lore release your install runs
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

`npm ci` does not build the workspace libraries, and the linter imports two of them, so the workflow builds them first. The linter fills any `${NAME}` an agent file names with a placeholder, because your install's environment is not available in CI.

## A custom stations service

Lore does not run your code. A pipeline station that needs your own logic is a `kind: service` station, served by a process you deploy yourself, anywhere that can reach the floor's HTTP API. It is built with `@re-cinq/floor-station`, the same package Lore's own stations use (see `apps/stations/src/code-review/read-review/station.ts`).

Declare the station in the pipeline. Its name is the key under `stations:`:

```yaml
stations:
  notify-owner:
    description: Tells the ticket's owner in Acme's own chat system.
    kind: service
    outcomes:
      - success
      - failed
    needs:
      - name: ticket
        kind: value
    produces:
      - name: notified_at
        kind: value
```

Serve it:

```ts
import { defineStation } from "@re-cinq/floor-station";

// The name must equal the station's key in assembly-line.yaml.
defineStation("notify-owner", async (brief, tools) => {
  const ticket = brief.needs.ticket;

  try {
    await postToAcmeChat(ticket, { signal: tools.signal });
  } catch (cause) {
    return { outcome: "failed", error: String(cause) };
  }

  return {
    outcome: "success",
    produced: { notified_at: new Date().toISOString() },
  };
});

async function postToAcmeChat(
  ticket: string,
  options: { signal: AbortSignal },
): Promise<void> {
  await fetch("https://chat.acme.example/api/notify", {
    method: "POST",
    body: JSON.stringify({ ticket }),
    signal: options.signal,
  });
}
```

Run it with `FLOOR_API_URL` and `FLOOR_SERVICE_TOKEN` set to the floor's address and a service token. The service needs a way out to the floor and nothing else: the floor never calls it. It claims the visits tagged `station:notify-owner` from the floor's queue. The brief carries each need by name (a value as its text, a file as an address for `tools.read`, a repository as `url@ref`). The function returns one of the outcomes the station declares and the values it produces; a file is produced with `tools.produce(name, bytes)`. A function that throws fails the visit with what it threw. If the floor cannot be reached, the visit goes back to the queue and is tried again.
