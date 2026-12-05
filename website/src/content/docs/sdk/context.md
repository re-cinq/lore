---
title: Context, knowledge and the traceability graph
description: Ask Lore's context builder what a repository knows about a question, search and read what Lore keeps of it, and read its specs from the traceability graph.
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

## Search what Lore keeps of a repository

`context.build` writes an answer. `knowledge.search` gives you the passages themselves: what Lore keeps of the repository in its knowledge layer, nearest to a question first.

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const found = await repo.knowledge.search({
  query: "retry failed webhooks",
  kind: "docs",
  limit: 5,
});

for (const hit of found.hits) {
  console.log(hit.key, hit.score, hit.text);
}
```

Lore keeps six kinds of things there:

| Kind | What it holds |
| --- | --- |
| `docs` | the repository's specs, decision records and other Markdown documents |
| `coverage` | spec statements with the tests that validate them |
| `history` | commits of the default branch |
| `issues` | issues and pull requests |
| `memories` | memories written for the repository |
| `episodes` | episodes written for the repository |

`kind` is optional: without it every kind is searched. `limit` is 10 unless you name one, 50 at most. `offset` moves the window, which never reaches past hit 100, and `has_more` says whether a next window holds more. With a `kind`, a page can hold fewer hits than its limit.

A hit carries its `kind` and the `key` Lore stored it under, such as `doc:specs/webhooks/spec.md` or `issue:12`. Both are `null` for a passage Lore did not store under one of its kinds.

`knowledge.fetch` reads one whole item by its kind and key:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const repo = LoreClient.fromEnv().project("acme/payments");

const item = await repo.knowledge.fetch("docs", "doc:specs/webhooks/spec.md");

if (item.status === "found") {
  console.log(item.content);
}
```

Both calls tell an empty answer from a layer that holds nothing:

| `status` | When |
| --- | --- |
| `ok` | the search ran; `hits` may be empty |
| `found` | the item is there, with its `content` |
| `not_found` | the layer holds no item under that key |
| `not_set_up` | the layer holds nothing of the repository yet, or this Lore has no knowledge layer |

A layer that could not be read rejects with a `LoreError`, so an outage never reads as "nothing found". The SDK does not write to the knowledge layer: Lore fills it from what it ingests.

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
