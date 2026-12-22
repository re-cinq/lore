# A custom stations service

Some lines need logic that only your organisation owns: posting to your own chat system, reading an internal database, calling a service behind your firewall. A step like that is a `kind: service` station, and the process that answers it is a stations service you deploy yourself.

## When to use one

Use a separate stations service when a step must run your own code. Steps that only need an agent prompt do not: write an agent file instead (see [Setting up and configuring a pack](setup.md)).

**Lore runs no client code.** Lore applies your pack and runs the floor, but it never loads, builds or executes code from your repository. Your stations service is a separate process, deployed and operated by you, next to your install.

## The station contract

A stations service is built on the published station contract, the `@re-cinq/floor-station` package. The floor never calls your process: the service claims visits from the floor's queue, does the work and reports an outcome. Each visit gives your function:

- `needs`: the items the station declared, by name;
- `tools`: what the function can do with the floor, including `tools.signal`, aborted when the visit's deadline passes.

The function returns an `outcome` that the station lists under `outcomes`, and `produced` for what the station declares under `produces`. A failure is reported as `{ outcome: "failed", error }`.

To read tickets, context or memory from Lore, use `@re-cinq/lore-sdk`: `LoreClient.fromEnv()` reads `LORE_API_URL` and `LORE_TOKEN`. The service calls Lore only through lore-api.

## A minimal example

The service, as a Node process with `@re-cinq/floor-station` and `@re-cinq/lore-sdk` installed:

```ts
import { defineStation } from "@re-cinq/floor-station";
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

// The name must equal the station's key under `stations:` in assembly-line.yaml.
defineStation("notify-owner", async ({ needs }, tools) => {
  try {
    const ticket = await lore
      .project(needs.repo)
      .issues.get(Number(needs.issue_number));

    await fetch("https://chat.acme.example/api/notify", {
      method: "POST",
      body: JSON.stringify({ text: `#${ticket.number} ${ticket.title}` }),
      signal: tools.signal,
    });
  } catch (cause) {
    return { outcome: "failed", error: String(cause) };
  }

  return {
    outcome: "success",
    produced: { notified_at: new Date().toISOString() },
  };
});
```

## How a line step points at it

In your own line's `<line>/assembly-line.yaml`, declare the station under `stations:` and name it from a node:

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

The station's key under `stations:` is the name your service passes to `defineStation`. Give the service the floor's address and service token, deploy it, and push the line to your pack. The full walk-through, with every field, is in [Create a station service](https://re-cinq.github.io/lore/station-services/create/).
