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

What the function is given and what it returns:

- **The brief** carries each need by name in `brief.needs`: a value as its text, a file as an address for `tools.read(name)`, a repository as `url@ref`. It also names the run (`runId`), the line (`lineId`) and the node (`nodeId`), which are what to key stored state on, so a visit that is tried again finds what the first one stored.
- **The result** is one of the outcomes the station declares, and the values it produces in `produced`. A file is produced with `tools.produce(name, bytes)`.
- **A function that throws** fails the visit with what it threw.
- **A call to Lore that is refused** rejects with a `LoreError`, whose `code` says why: [Errors](/lore/sdk/errors/).
- **`tools.signal`** is aborted when the visit's deadline passes.
- **If the floor cannot be reached**, the visit goes back to the queue and is tried again.

`defineStation` starts claiming at once. One process can serve several stations: call `defineStation` once for each.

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
