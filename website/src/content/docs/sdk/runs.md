---
title: Tasks and runs
description: List a repository's tasks, read the runs of your assembly lines with their stations and logs, and start a line.
sidebar:
  order: 4
  label: Tasks and runs
---

## A repository's tasks

`tasks.recent` lists the newest tasks of a repository, 5 in this example:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { tasks } = await repo.tasks.recent(5);

for (const task of tasks) {
  console.log(task.id, task.task_type, task.status, task.pr_url);
}
```

The SDK creates no task. Code is implemented from a ticket in the repository's backlog; see [Loops](/lore/sdk/loops/).

## Runs

A run is one walk of an assembly line. `runs.list` reads a page of them, for every repository or for one:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const page = await lore.runs.list({ repo: "acme/payments", limit: 20 });

console.log(page.runs.length, page.next_cursor);
```

`runs.get` reads one run with the stations it visited, and `runs.nodeLogs` the log of one of them:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const run = await lore.runs.get("0b9f6c1e-run");
const log = await lore.runs.nodeLogs("0b9f6c1e-run", "tdd-round");

console.log(run.line.status, run.nodes.length, log.logs);
```

`open: true` lists the runs that are queued or running, and every run in the answer carries its start items. Give `open` or `status`, not both:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { runs } = await lore.runs.list({ open: true, line: "handover" });

for (const run of runs) {
  console.log(run.id, run.status, run.startItems?.issue_url?.ref);
}
```

## A run's bag

`runs.bag` reads what a run holds now: its repository, line, outcome and reason, and every item in its bag by name. An item has a `kind` (`value`, `file` or `git`), a `ref`, who put it there (`by`) and, for a `git` item, the commit (`sha`). They are the floor's own items, so one run's bag can be handed to the next line as its start items:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { run, bag } = await lore.runs.bag("0b9f6c1e-run");

if (run.outcome === "success" && run.repo) {
  await lore.lines.start("release", {
    repo: `github.com/${run.repo}`,
    startItems: { issue_url: bag.issue_url, branch: bag.branch },
  });
}
```

## A node's visits

`runs.visits` reads every visit of one node of a run, oldest first. Each has what the station was briefed with (`brief.needs`) and, once it closed, its `report`: the outcome, what it produced by name, and its error. An open visit has `report: null`. `open: true` lists only the visits still open, which is how to find one that waits at a gate:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { visits } = await lore.runs.visits("0b9f6c1e-run", { node: "approve" });

const rejections = visits.filter((visit) => visit.report?.outcome === "rejected");
const waiting = visits.find((visit) => visit.report === null);
const lastHead = visits.findLast((visit) => visit.report)?.report?.produced.head_sha;

console.log(rejections.length, waiting?.id, lastHead);
```

## Answer a waiting visit

A visit nobody claims, such as a person's decision at a gate, is answered with `runs.answerVisit`. The floor takes the answer as the event `station_run.reported`, and that is the only `name` the call accepts. The `payload` holds the visit's `report`, and `reportedBy` when a person decided:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const answered = await lore.runs.answerVisit("0b9f6c1e-run", "5d2c-visit", {
  name: "station_run.reported",
  payload: { report: { outcome: "approved" }, reportedBy: "octocat" },
  dedupeKey: "approve-comment-2291",
});

console.log(answered.deadAt, answered.lastError);
```

The call needs the `write` scope. Send the same `dedupeKey` again and the floor takes it as the same answer, so a retry is delivered once; the key counts for that visit only. Lore refuses a visit that has closed (`conflict`), a visit of another run (`not_found`), and a run of a line Lore ships itself (`forbidden`). `deadAt` and `lastError` are set when the floor gave up on the event.

## Blobs

A `file` item's `ref`, and a file a visit produced, is the hash of a blob. `blobs.get` reads its bytes and mime type. It takes the run the hash came from, because Lore serves a blob only through a run that refers to it:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { bag } = await lore.runs.bag("0b9f6c1e-run");
const report = await lore.blobs.get(bag.report.ref, { run: "0b9f6c1e-run" });

console.log(report.mime, new TextDecoder().decode(report.bytes));
```

A hash the run does not refer to rejects with `not_found`, and a blob over 8 MiB with `too_large`.

The SDK has no call that stores a blob. A station stores bytes during its visit with `tools.produce` of `@re-cinq/floor-station`; see [Create a station](/lore/station-services/create/).

## A service token for a station service

A station service reads all of the above with a token that holds only `read`, minted at `POST /api/tokens`; `runs.answerVisit` needs `write` as well. It needs no `FLOOR_SERVICE_TOKEN` for any of these calls. Such a token reaches the runs of every onboarded repository and no other: a run of a repository Lore has not onboarded rejects with `not_found`, and `runs.list` leaves it out.

These calls need Lore 2.7.0 or later.

## Start a line

`lines.start` starts one of your own lines for a GitHub issue. Lore takes the issue's author as the person who started the run.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const started = await lore.lines.start("request-intake", {
  repo: "github.com/acme/payments",
  startItems: {
    issue_url: {
      kind: "value",
      ref: "https://github.com/acme/payments/issues/412",
      by: "acme-stations",
    },
  },
});

console.log(started.run.id, started.joined);
```

This call is for a station service inside the cluster. It takes the line-start token of your install as its token, not a scoped one, and it must be switched on first: [Start a line from your service](/lore/station-services/start-a-line/).
