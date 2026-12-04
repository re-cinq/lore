---
title: Loops
description: Read which loops a repository runs, switch one on or off, resume a paused loop, and start one ticket on the implementation loop.
sidebar:
  order: 5
  label: Loops
---

A loop is work Lore does on a repository by itself: implementing tickets, reviewing pull requests, merging them, triaging issues. Each repository switches its loops on and off.

## Read the loops

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const { loops } = await repo.loops.list();

for (const loop of loops) {
  console.log(loop.key, loop.enabled, loop.paused?.reason);
}
```

A loop that is switched on can still be paused, for example when its agents ran out of model credit. `paused` then says why.

## Switch, resume and start

These three need the `admin` scope.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

await repo.loops.enable("review");
await repo.loops.disable("merge");
await repo.loops.resume("implementation");
await repo.loops.startTicket(412);
```

- `enable` and `disable` take the key of a loop. A key Lore does not have is a compile error.
- `resume` lifts a pause and leaves the switch as it is.
- `startTicket` starts the implementation loop on one ticket now, beside the runs the loop already has. The ticket still passes the loop's guards: the loop is on and not paused, the issue is open and nothing blocks it. A ticket that does not pass, or that is already being worked on, is refused with the code `conflict`.
