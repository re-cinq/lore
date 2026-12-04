---
title: What a station service is
description: A station service is your own process that serves the service stations of your assembly lines and starts your lines. What it can do, who calls whom, and why a start goes through lore-api.
sidebar:
  order: 1
  label: What a station service is
---

Starting a line through lore-api needs a release newer than 2.3.0. Serving stations does not depend on it.

A station service is a process you build and deploy yourself. It does the steps of your assembly lines that need your own code: reading your ticket system, calling your chat, deciding when a line starts. Lore runs none of your code. Your service runs in your own namespace, with your own image, and Lore never calls it.

## What a station service does

A station service does one or both of these:

- **It serves the `kind: service` stations of your lines.** A line in your pack can have a station of `kind: service`. When a run reaches it, the floor puts a visit for that station on its queue. Your service claims the visit, does the work and reports an outcome. It is built with `@re-cinq/floor-station`, the package Lore's own stations use, and reads and writes what Lore holds (issues, tickets, context, memory) with `@re-cinq/lore-sdk`: `LoreClient.fromEnv()` gives it a typed client from two environment variables. See [Create a station service](/lore/station-services/create/) and [the SDK](/lore/sdk/install/).
- **It starts your lines.** A poller in your service finds work, such as a new GitHub issue, and starts one of your lines for it. A station of one line can start the next line. Every start goes through lore-api, so that the run's agents get a git credential. See [Start a line from your service](/lore/station-services/start-a-line/).

## Who calls whom

```text
your service ── claims and reports visits ─────────────────────▶ the floor
your service ── starts a line ──▶ lore-api ── starts the run ──▶ the floor
your service ── reads issues, context and memory ──────────────▶ lore-api
the floor ───── asks for each agent's git credential ──────────▶ lore-api
nothing calls your service
```

| Caller | Calls | For |
| --- | --- | --- |
| your service | the floor, at `FLOOR_API_URL` | claiming the visits of your service stations and reporting them |
| your service | lore-api, at `LORE_LINE_START_URL` | starting one of your lines |
| your service | lore-api, at `LORE_API_URL` | reading and writing what Lore holds, with a scoped token |
| lore-api | the floor | starting the run, then recording who started it |
| the floor | lore-api | a git credential for each agent visit, decided by the recorded starter |
| nobody | your service | your service needs no Service object and no ingress |

## Why a start goes through lore-api

An agent that clones a repository asks for a git credential, and lore-api gives one only to a run whose start it recorded: a person, the author of a GitHub event, or a schedule. A run your service starts directly on the floor has no such record, so every agent of that run is refused at clone with `403 run_start_unknown`.

lore-api serves the floor's own start call for your service. It reads the GitHub issue your start names, takes the issue's author as the person who started the run, checks that author's access to the repository, starts the run on the floor and then records who started it. From then on the run is treated like a run Lore started from a GitHub event: its agents get a credential at the author's level, checked again at every request.

## Next

1. [Build a station on your machine](/lore/station-services/local-setup/): from an empty folder to a station answering a visit in floor studio, with no cluster.
2. [Create a station service](/lore/station-services/create/): declare a station, serve it, run it.
3. [Start a line from your service](/lore/station-services/start-a-line/): the install values, the token, the second client and the start.
4. [The security model](/lore/station-services/security/): which credential opens what.
5. [A complete example](/lore/station-services/example/): a poller, a station and a line, with every file.
6. [When a start is refused](/lore/station-services/troubleshooting/): each refusal, what it means and what to change.
