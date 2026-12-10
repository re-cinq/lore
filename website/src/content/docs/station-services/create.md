---
title: Create a station service
description: Declare a service station in a line of your pack, serve it with @re-cinq/floor-station, read what it needs from Lore with @re-cinq/lore-sdk, and run it with the floor's address and service token.
sidebar:
  order: 3
  label: Create a station service
---

Serving stations does not depend on a particular release. Starting lines from the same service needs a release newer than 2.3.0; see [Start a line from your service](/lore/station-services/start-a-line/).

A station that needs your own code is a `kind: service` station. You declare it in a line of your pack, serve it from a process you deploy, and give that process the floor's address and service token. The floor never calls your process: it claims its work from the floor's queue.

## 1. Declare the station

A line of your own lives in your pack, in a folder named like the line, as `<line>/assembly-line.yaml`. The pack's layout, and how it reaches the floor, are in the [pack layout reference](https://github.com/re-cinq/lore/blob/main/docs/using-lore/pack-layout-reference.md).

Declare the station under `stations:`. Its name is its key there:

```yaml
stations:
  notify-owner:
    description: Tells the ticket's owner in Acme's own chat system.
    kind: service
    outcomes:
      - success
      - failed
    needs:
      - name: repo
        kind: value
      - name: issue_number
        kind: value
    produces:
      - name: notified_at
        kind: value
```

A node of the line names it, and an edge leaves the node for each of its outcomes:

```yaml
line:
  # id, entry, exit, fail and args as for any line
  nodes:
    - id: notify
      station: notify-owner
    - id: done
    - id: failed
  edges:
    - from: notify
      to: done
      on: success
    - from: notify
      to: failed
      on: failed
```

### What a service station can declare

| Field | Required | What it says |
| --- | --- | --- |
| `kind` | yes | `service`: a process of yours claims the station's visits. |
| `description` | no | What the station does, shown to a person reading the line. |
| `outcomes` | yes | The outcomes the station reports. `failed` can be reported whether it is listed or not, so list it and give it an edge: a node with no edge for an outcome halts the run. |
| `outcome_descriptions` | no | What each outcome means, by outcome, for a person reading the run. |
| `needs` | yes | What a visit is given from the run's bag. May be `[]`. |
| `produces` | yes | What a visit writes into the bag. May be `[]`. |

A need:

| Field | What it says |
| --- | --- |
| `name` | The need's name, and the bag item that fills it. It is the key your code reads in `brief.needs`. |
| `kind` | `value` is text, `file` is bytes your code reads with `tools.read`, `git` is a repository your code gets as `url@ref`. A `git` need must be a `git` argument of the line. |
| `optional` | `true` opens the visit without the item when the bag does not hold it. |
| `fresh` | `true` takes only an item produced since a person last acted on the run. An older one counts as not there. |
| `collect` | For a `value` need after a fan-out: the name of the item each branch produced. The need is a JSON array of them, in branch order. |

A produce:

| Field | What it says |
| --- | --- |
| `name` | The name of the bag item the station writes. |
| `kind` | `value` is text returned in `produced`, `file` is bytes stored with `tools.produce`. |
| `description` | What the item holds, for a person reading it. |
| `enum` | For a `value`: the values it may hold. A report with another value is refused. |

A required need must be an argument of the line, or produced on every path into the node. The floor refuses a line where it can be empty.

`path` on a need or a produce, `agent_definition`, `conversation` and `result_required` are for agent stations, and `route` is for human stations. A service station takes none of them.

### What a node and an edge can add

A station is the definition, and a node is one use of it. One station can sit at two nodes of a line, or in several lines.

| On a node | What it does |
| --- | --- |
| `bind` | Fills a need from a bag item of another name: `bind: { issue_number: ticket }`. |
| `reports` | Events that answer a visit waiting at this node, each with the outcome it reports, in place of a report from your service. |
| `fanout` | Runs another node once for each entry of a list this node's station produces. See below. |
| `start` | The event that opens this node in a run. Its needs must then be arguments or files of the line. |
| no `station` | A marker. It reports `success` at once: use one for the exit and the fail node. |

| On an edge | What it does |
| --- | --- |
| `on` | The outcome that takes the edge, or `always` for any outcome. An edge on the exact outcome wins over `always`. |
| `iteration_max` | How many times one run may take the edge. A run that needs it once more ends with the outcome `iteration_max`. |
| `unattended_max` | The same limit, counted from when a person last acted on the run. |

A cycle needs an edge with one of the two limits, or a human station, or the floor refuses the line.

To fan out, the station produces a `value` that is a JSON array of strings, as text, and its node names that value and the node to run for each entry. The station of that node declares a need named `item`, which is the entry. A later station gathers what the branches produced with `collect`:

```yaml
line:
  # id, entry, exit, fail, args and edges as for any line
  nodes:
    - id: split
      station: list-owners
      fanout:
        over: owners
        to: notify
    - id: notify
      station: notify-owner
    - id: report
      station: report-notified
stations:
  list-owners:
    kind: service
    outcomes: [success, failed]
    needs: []
    produces:
      - name: owners
        kind: value
  notify-owner:
    kind: service
    outcomes: [success, failed]
    needs:
      - name: item
        kind: value
    produces:
      - name: notified_at
        kind: value
  report-notified:
    kind: service
    outcomes: [success, failed]
    needs:
      - name: times
        kind: value
        collect: notified_at
    produces: []
```

The node that fans out needs a `success` edge to the node it fans out to, and that node needs an edge for `failed`. Floor studio does not run a line that fans out: test one on a cluster.

### Values that differ between installs

A value of `assembly-line.yaml` or of an agent file's frontmatter may name an environment variable as `${NAME}`, such as an image or an address. Lore fills it from its own environment when it applies the pack, and refuses the file when the variable is not set. It is never filled into an agent's prompt.

This sets nothing in your service, which reads its own environment where you deploy it. An agent of your line gets environment variables from its agent file, as plain values under `config.env`:

```yaml
config:
  env:
    ACME_REGION: eu-west-1
    ACME_CHAT_URL: ${ACME_CHAT_URL}
```

These values are stored as written, so keep credentials out of them. Every field of the two files, and every refusal, is in the floor's [pipeline file](https://re-cinq.github.io/floor/specs/pipeline-file/), [agent file](https://re-cinq.github.io/floor/specs/agent-file/) and [placeholders](https://re-cinq.github.io/floor/specs/placeholders/) references.

## 2. Serve it

Serve the station with [`@re-cinq/floor-station`](https://www.npmjs.com/package/@re-cinq/floor-station), the package Lore's own stations use. What the station needs from Lore, here the ticket, it reads with [`@re-cinq/lore-sdk`](/lore/sdk/install/):

```ts
import { defineStation } from "@re-cinq/floor-station";
import { LoreClient } from "@re-cinq/lore-sdk";

// Reads LORE_API_URL and LORE_TOKEN.
const lore = LoreClient.fromEnv();

// The name must equal the station's key in assembly-line.yaml.
defineStation("notify-owner", async ({ needs }, tools) => {
  try {
    const ticket = await lore
      .project(needs.repo)
      .issues.get(Number(needs.issue_number));

    await postToAcmeChat(`#${ticket.number} ${ticket.title}`, tools.signal);
  } catch (cause) {
    return { outcome: "failed", error: String(cause) };
  }

  return {
    outcome: "success",
    produced: { notified_at: new Date().toISOString() },
  };
});

// Acme's own chat system: the part of the station that is yours alone.
async function postToAcmeChat(text: string, signal: AbortSignal): Promise<void> {
  await fetch("https://chat.acme.example/api/notify", {
    method: "POST",
    body: JSON.stringify({ text }),
    signal,
  });
}
```

To write and try such a station on your own machine first, follow [Build a station on your machine](/lore/station-services/local-setup/).

### The brief

The function's first argument is the visit's brief:

| Field | What it holds |
| --- | --- |
| `needs` | Each need by name: a value as its text, a file as an address for `tools.read(name)`, a repository as `url@ref`. An optional need the bag does not hold is not there. |
| `runId` | The run this visit belongs to. |
| `lineId` | The line that run walks. |
| `nodeId` | The node this visit is a pass at. |
| `iteration` | Which pass at the node this visit is. |
| `visitId` | This visit. A visit that is tried again is a new visit. |

Key what must survive a second try on `runId`, and on `nodeId` beside it when the state belongs to one node, so the next visit finds what the first one stored.

### The tools

The second argument is what the function can do with the floor:

| Tool | What it does |
| --- | --- |
| `tools.read(name)` | The bytes of a `file` need. |
| `tools.produce(name, bytes)` | Stores a `file` the station produces, as bytes or text, and names it in the report. |
| `tools.modelCall({ model, costUsd, usage })` | Records a model call your code made, so the run's cost counts it. |
| `tools.signal` | An `AbortSignal`, aborted when the visit's deadline passes. Hand it to every call that can wait. |
| `tools.start(lineId, starting)` | Starts a run on the floor. Do not use it with Lore: see below. |

A station that reads a file, calls a model of its own and writes a file:

```ts
import { defineStation } from "@re-cinq/floor-station";

defineStation("translate-notes", async ({ needs }, tools) => {
  const notes = await tools.read("notes");
  const { text, costUsd } = await translate(
    notes.toString(),
    needs.language,
    tools.signal,
  );

  await tools.modelCall({ model: "acme-translate-2", costUsd });
  await tools.produce("translation", text);

  return { outcome: "success" };
});

// Acme's own model: the part of the station that is yours alone.
async function translate(
  text: string,
  language: string,
  signal: AbortSignal,
): Promise<{ text: string; costUsd: number }> {
  const answer = await fetch("https://models.acme.example/translate", {
    method: "POST",
    body: JSON.stringify({ text, language }),
    signal,
  });

  return (await answer.json()) as { text: string; costUsd: number };
}
```

Its station declares `notes` as a `file` need, `language` as a `value` need and `translation` as a `file` produce.

### The result

| Field | What it holds |
| --- | --- |
| `outcome` | One of the outcomes the station declares, or `failed`. |
| `produced` | The `value` items the station produces, by name. Every value is text: a number goes in as `String(n)`, a list as `JSON.stringify(list)`. A file is produced with `tools.produce`, not here. |
| `error` | Why the visit failed, shown on the run. |

What happens around the function:

- **A function that throws** fails the visit with what it threw.
- **A call to Lore that is refused** rejects with a `LoreError`, whose `code` says why: [Errors](/lore/sdk/errors/).
- **The result is posted once**, however often it is sent.
- **If the floor cannot be reached**, the visit goes back to the queue and is tried again.
- **A visit nobody claims** fails after 30 minutes with `unclaimed: no worker offers ...`: no running service defines a station of that name.

### Options

`defineStation` starts claiming at once. One process can serve several stations: call `defineStation` once for each. A third argument changes how it claims:

| Option | What it sets |
| --- | --- |
| `floorUrl` | The floor's address. `FLOOR_API_URL` when absent. |
| `token` | The floor's service token. `FLOOR_SERVICE_TOKEN` when absent. |
| `claimLimit` | How many visits to take from the queue at once. They are worked one after another. |
| `idleMs` | How long to rest after finding nothing. |
| `onError` | Called with what the loop survives: a floor out of reach, a result it could not post. |
| `start` | `false` starts no loop. Your code then calls `once()`. |

It returns the running station: `once()` makes one pass over the queue and answers how many visits it took, and `stop()` lets the visit in hand finish, then stops. Stop on the signal Kubernetes sends before it ends the pod, so a rollout cuts no visit short:

```ts
import { defineStation } from "@re-cinq/floor-station";

const station = defineStation(
  "notify-owner",
  async () => ({ outcome: "success" }),
  { onError: (error) => console.error("[acme-stations]", error) },
);

process.on("SIGTERM", () => void station.stop());
```

Do not start a line with `tools.start` or with a floor client built on `FLOOR_SERVICE_TOKEN`. Both start the run on the floor, where Lore has no record of who started it, and its agents are refused at clone. Start lines through lore-api: [Start a line from your service](/lore/station-services/start-a-line/).

## 3. Run it

The service reads four environment variables:

| Variable | Value |
| --- | --- |
| `FLOOR_API_URL` | the floor's Service inside the cluster: `http://lore-floor-api.lore-floor.svc.cluster.local:8080` |
| `FLOOR_SERVICE_TOKEN` | the floor's service token, the `serviceToken` key of the Secret `floor-api` in `lore-floor` |
| `LORE_API_URL` | your Lore's address, such as `https://lore.acme.example` |
| `LORE_TOKEN` | a Lore API token with the scopes the station's calls need; this station only reads, so `read` |

An administrator creates the Lore token; [Install and authenticate](/lore/sdk/install/) shows how, and lists the scope of each call. A station that asks Lore nothing needs neither `LORE_*` variable.

Copy the floor's token into a Secret of your service's namespace, here `acme-stations`:

```bash
kubectl create namespace acme-stations
kubectl -n acme-stations create secret generic acme-stations-floor \
  --from-literal=token="$(kubectl -n lore-floor get secret floor-api -o jsonpath='{.data.serviceToken}' | base64 -d)"
```

This token is an administrator's credential for the floor, the same one Lore's own services hold. Whoever has it can change lines, schedules and agents on the floor, and a run a floor schedule starts gets git credentials without a person being checked. Give it only to a service you trust as you trust Lore's own stations, and read [The security model](/lore/station-services/security/) first. Your copy does not follow a rotation of the floor's token: copy it again after one.

The floor's API admits only the namespaces its network policy lists. Add yours in the values of the `lore-install` chart, keeping the two that are there, and upgrade:

```yaml
floor:
  apiNetworkPolicy:
    allowedNamespaces: [lore-api, lore-stations, acme-stations]
```

The service needs a way out to the floor and to Lore, and nothing else: no Service object, no ingress, no port. [A complete example](/lore/station-services/example/) has the Deployment.
