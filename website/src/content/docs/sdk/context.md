---
title: Context and the traceability graph
description: Ask Lore's context builder what a repository knows about a question, and read a repository's specs from the traceability graph.
sidebar:
  order: 2
  label: Context
---

## Build context for a question

`context.build` asks the context builder what the repository knows about a question: its conventions, decisions, specs and memories, written as one block of text within a token budget.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const context = await repo.context.build({
  query: "how do we retry failed webhooks?",
  max_tokens: 4000,
});

console.log(context.text);
```

`max_tokens` is optional. `text` is `null` when Lore found nothing for the question.

The answer always comes from the context builder. `context.build` takes no template and no backend, and it rejects when the builder did not write the answer:

| Code | When |
| --- | --- |
| `context_builder_off` | the context builder is switched off for the organization |
| `context_builder_failed` | the context builder failed for this question |

## Read the traceability graph

`trace.read` reads one kind of the repository's traceability graph. The kind `specs` lists the specs Lore has ingested, and `document` reads one of them with its statements and the tests linked to each:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const specs = await repo.trace.read("specs");
const spec = await repo.trace.read("document", {
  path: "specs/webhooks/spec.md",
});

console.log(specs, spec);
```
