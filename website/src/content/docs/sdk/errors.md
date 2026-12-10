---
title: Errors
description: Every SDK call resolves to the route's answer or rejects with one LoreError. Its codes, what each means, and how to wait out a rate limit.
sidebar:
  order: 8
  label: Errors
---

A call resolves to the route's typed answer or rejects with a `LoreError`. There is no other outcome and no result object to unwrap.

```ts
import { LoreClient, LoreError } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

try {
  await repo.loops.enable("merge");
} catch (error) {
  if (!(error instanceof LoreError)) {
    throw error;
  }

  console.error(error.code, error.status, error.reason, error.message);
}
```

| Field | What it holds |
| --- | --- |
| `code` | one of the codes below |
| `status` | the HTTP status Lore answered with; absent when it did not answer |
| `reason` | Lore's own word for the refusal, such as `issue_closed`, when it gave one |
| `message` | the method, the route and the reason |
| `retryAfterSeconds` | for `rate_limited`, how long Lore asks you to wait, when it said so |

## The codes

| Code | When |
| --- | --- |
| `not_configured` | `LoreClient.fromEnv()` found no `LORE_API_URL` or no `LORE_TOKEN` |
| `bad_request` | 400, or a repository name that is not `owner/name` |
| `unauthorized` | 401: no token, or one Lore does not know |
| `insufficient_scope` | 403: the token lacks the scope the route needs |
| `forbidden` | any other 403 |
| `not_found` | 404 |
| `conflict` | 409, such as approving a plan twice |
| `too_large` | 413, such as a blob over 8 MiB |
| `rate_limited` | 429 |
| `not_implemented` | 501 |
| `no_floor` | 503: this Lore has no floor to run lines on |
| `unavailable` | any other status outside 2xx |
| `unreachable` | no answer: nothing listens at the address, or `timeoutMs` passed |
| `bad_response` | an answer that does not fit the route's schema |
| `context_builder_off` | `context.build`: the context builder is switched off |
| `context_builder_failed` | `context.build`: the context builder failed for this question |

## The client never retries

A call is sent once. What to do with a refusal is your decision, because only you know whether the call is safe to send twice: a second `issues.create` after a timeout can file the issue twice.

Waiting out a rate limit is safe:

```ts
import { LoreClient, LoreError } from "@re-cinq/lore-sdk";
import { setTimeout as wait } from "node:timers/promises";

const lore = LoreClient.fromEnv();

async function listRuns(repo: string) {
  try {
    return await lore.runs.list({ repo });
  } catch (error) {
    if (!(error instanceof LoreError) || error.code !== "rate_limited") {
      throw error;
    }
    await wait((error.retryAfterSeconds ?? 60) * 1000);

    return lore.runs.list({ repo });
  }
}

console.log(await listRuns("acme/payments"));
```

## An answer that does not fit

Every answer is checked against the schema of its route before the method returns it. An answer that does not fit rejects with `bad_response`, and the message names the first field that failed. You meet it when the SDK and the Lore it calls are too far apart; see [Versions](/lore/sdk/versioning/).
