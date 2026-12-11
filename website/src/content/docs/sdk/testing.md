---
title: Test without a Lore
description: Unit-test code that calls the SDK against a fake Lore in the same process, or start the fake as a server on your machine.
sidebar:
  order: 10
  label: Test without a Lore
---

The package holds a fake Lore. It serves every route the client calls from a seed held in memory, checks the token and its scopes as lore-api does, and its answers are checked against the same contract the client validates.

## In a unit test

`createTestLore` gives a client whose calls are answered by the fake in the same process, with no server and no network:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({
  repos: {
    "acme/payments": {
      issues: [{ number: 412, title: "Retry webhooks" }],
    },
  },
});
const repo = lore.project("acme/payments");

const filed = await repo.issues.create({ title: "Dedupe on event id", body: "" });
const { issues } = await repo.issues.list();

console.log(filed.number, issues.length);
```

Two clients share nothing. To test how your code takes a refusal, give the client fewer scopes:

```ts
import { LoreError } from "@re-cinq/lore-sdk";
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({ repos: { "acme/payments": {} } }, { scopes: ["read"] });

const refusal = await lore
  .project("acme/payments")
  .issues.create({ title: "Retry webhooks", body: "" })
  .catch((error: unknown) => error);

console.log(refusal instanceof LoreError && refusal.code);
```

## As a server

The same fake runs as a server on `127.0.0.1`, for a process that reads `LORE_API_URL` and `LORE_TOKEN`:

```bash
npx @re-cinq/lore-sdk fake --seed seed.json
```

```text
lore-sdk: fake Lore at http://127.0.0.1:41873
  export LORE_API_URL=http://127.0.0.1:41873
  export LORE_TOKEN=lore_fake_…
```

Its token carries `read` and `write` unless `--scope` names others, and each start makes a new token. `--port` picks the port.

## Runs, visits and blobs in the seed

A seeded run takes the `startItems` and the `bag` the floor would hold, and each of its `nodes` takes `visits`. A visit with no `report` is open, and `runs.answerVisit` closes it with the report it is given. `blobs` holds the bytes by hash, as `text` or as `base64`:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const notes = `sha256-${"a".repeat(64)}`;
const lore = createTestLore({
  repos: { "acme/payments": {} },
  runs: [
    {
      id: "run-1",
      line: "handover",
      repo: "acme/payments",
      status: "running",
      startItems: {
        issue_url: { kind: "value", ref: "https://github.com/acme/payments/issues/412", by: "start" },
      },
      bag: { notes: { kind: "file", ref: notes, by: "review" } },
      nodes: [{ name: "approve", visits: [{ id: "visit-1", needs: { notes } }] }],
    },
  ],
  blobs: { [notes]: { text: "Retry on 5xx only." } },
});

await lore.runs.answerVisit("run-1", "visit-1", {
  name: "station_run.reported",
  payload: { report: { outcome: "approved" } },
  dedupeKey: "approve-1",
});
const { visits } = await lore.runs.visits("run-1", { node: "approve" });
const blob = await lore.blobs.get(notes, { run: "run-1" });

console.log(visits[0].report?.outcome, new TextDecoder().decode(blob.bytes));
```

| Seed field | Holds | When left out |
| --- | --- | --- |
| `runs[].startItems` | the run's start items by name: `kind`, `ref`, `by` and an optional `sha` | none |
| `runs[].bag` | what the run's bag holds beside its start items, in the same item shape | the start items alone |
| `runs[].nodes[].visits` | the node's visits: `id`, `iteration`, `openedAt`, `closedAt`, `needs` and `report` | none; a visit is iteration 1, open, with no needs |
| `blobs` | by hash (`sha256-` and 64 hex digits): `mime` and exactly one of `text` and `base64` | none; `mime` is `text/plain` |

The fake serves a blob only through a run that names its hash in a start item, a bag item, a visit's needs or what a visit produced, as Lore does.

## Comments and collaborators in the seed

A seeded issue takes `comments`, and a repository takes `collaborators`, each login with its access. A label, a state or a comment written through the fake is read back by the matching read:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({
  repos: {
    "acme/payments": {
      collaborators: { octocat: "write", ana: "read" },
      issues: [
        {
          number: 412,
          title: "Retry webhooks",
          comments: [{ author: { login: "octocat", id: 583231 }, body: "/approve" }],
        },
      ],
    },
  },
});
const repo = lore.project("acme/payments");

await repo.issues.comment(412, "Approved by @octocat.");
await repo.issues.addLabels(412, ["approved"]);
const { comments } = await repo.issues.comments(412);

console.log(comments.at(-1)?.author.login, await repo.issues.canWrite("ana"));
```

| Seed field | Holds | When left out |
| --- | --- | --- |
| `repos[].issues[].comments` | the issue's comments: `id`, `author` (`login` and `id`), `body`, `createdAt` and `updatedAt` | none; an `id` counts up from 1 within the issue, and both dates are `1970-01-01T00:00:00.000Z` |
| `repos[].collaborators` | each login's access: `admin`, `write`, `read` or `none` | none; `canWrite` answers false for a login the seed does not name |

A comment added through the fake is authored by `lore[bot]`, the fake's stand-in for Lore's GitHub App.

## A repository's git in the seed

A seeded repository takes `git`: what its git host would answer. The seed's top level takes `organisation`, the repositories Lore's App is installed on beside the seeded ones, and `login`:

```ts
import { createTestLore } from "@re-cinq/lore-sdk/testing";

const lore = createTestLore({
  organisation: [{ fullName: "acme/ledger", visibility: "internal" }],
  repos: {
    "acme/payments": {
      git: {
        branches: { main: "a1b2c3", "feature/retries": "d4e5f6" },
        files: { "feature/retries": { "package.json": '{ "version": "1.4.0" }' } },
        commits: {
          "feature/retries": [
            { sha: "d4e5f6", message: "Retry on 5xx", date: "2026-12-01T10:00:00Z" },
          ],
        },
        pulls: [
          { number: 418, title: "Retry on 5xx", state: "open", branch: "feature/retries" },
        ],
        checks: {
          d4e5f6: {
            checkRuns: [
              { id: 1, name: "test", status: "completed", conclusion: "success", app: "github-actions" },
            ],
          },
        },
      },
    },
  },
});
const repo = lore.project("acme/payments");

const open = await repo.git.pulls.openForHead("feature/retries");
const { repositories } = await lore.projects.organisation();

console.log(open?.number, repositories.map((repository) => repository.onboarded));
```

| Seed field | Holds | When left out |
| --- | --- | --- |
| `repos[].git.defaultBranch` | the default branch | `main` |
| `repos[].git.visibility` | `public`, `private` or `internal` | `private` |
| `repos[].git.branches` | each branch's head commit | none |
| `repos[].git.files` | by ref, each path's text | none; a ref left out of `file` is the default branch |
| `repos[].git.commits` | by ref, its commits newest first: `sha`, `message`, `date`, the `parents` shas, the `author` login and the `files` each changed | none; no parents, author `null` |
| `repos[].git.tags` | each tag's commit | none |
| `repos[].git.comparisons` | by `base...head`: `ahead`, `behind` and `files`; the commits a comparison lists are the commits of `head` that `base` lacks | 0 ahead, 0 behind, no files |
| `repos[].archived` | whether the repository is archived | not archived |
| `repos[].git.pulls` | the pull requests: `number`, `title`, `state`, `branch` and the optional rest | none |
| `repos[].git.checks` | by ref: `checkRuns` and `statuses` | two empty lists |
| `organisation` | repositories of the organisation that are not onboarded: `fullName`, `visibility` and `archived` | none; every seeded repository is listed, as onboarded |
| `login` | the login the changes carry, or `null` | `lore[bot]` |

A change made through the fake is read back from the same seed: a branch `git.createBranch` made or `git.resetBranch` moved answers its new head, a `git.commit` moves its branch, is listed first in the branch's commits and changes the files read at that branch, and a pull request `git.pulls.create` opened or `git.pulls.update` changed is the one the pull request reads answer. The fake refuses what Lore refuses: a reset of or a commit to the seeded default branch, a branch that exists, and a head that is not the expected one.

## What the fake does not do

What the fake does with a write is its own and simpler than Lore's. A ticket, memory or knowledge search matches words, and a knowledge search answers the items the seed lists under the repository's `knowledge` (a `kind`, a `key` and a `content` each); a repository seeded with none answers `not_set_up`. A started line is a queued run that nothing works on. An answered visit closes and the run does not move on: no next station is visited. Every repository in the seed is onboarded, so the fake never refuses a run for its repository. The context builder answers the block the seed holds for the repository. The repository list answers the seed's `repos` in their order, each with the `team` the seed names for it, onboarded when the fake started.
