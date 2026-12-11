---
title: Install and authenticate
description: Install @re-cinq/lore-sdk, create a client with your Lore's address and a scoped token, and see which scope each call needs.
sidebar:
  order: 1
  label: Install and authenticate
---

`@re-cinq/lore-sdk` is a typed client for the Lore API. Every argument and every answer is a type generated from lore-api's OpenAPI document, and every answer is checked against its schema before a method returns it.

## Install

The package needs Node 22 or newer. Its only dependency is `zod`.

```bash
npm install @re-cinq/lore-sdk
```

## Create a client

A client holds the address of one Lore and one token:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = new LoreClient({
  url: "https://lore.acme.example",
  token: "lore_…",
});

const repo = lore.project("acme/payments");
const { loops } = await repo.loops.list();
```

`lore.project("owner/name")` gives the views of one repository. The views that belong to the whole organization (`projects`, `memory`, `episodes`, `runs`, `lines`) are on the client itself.

In a service, read both values from the environment. `LoreClient.fromEnv()` reads `LORE_API_URL` and `LORE_TOKEN`, and rejects with the code `not_configured` when one is missing:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();
```

Two more options are there when you need them: `timeoutMs` (30 seconds when not named) and `fetch`, the function every call goes through.

## List the repositories

`projects.list` reads the repositories Lore has onboarded, so a script does not have to know each name beforehand:

```ts
import { LoreClient } from "@re-cinq/lore-sdk";

const lore = LoreClient.fromEnv();

const { repos, total } = await lore.projects.list();

for (const repo of repos) {
  const { loops } = await lore.project(repo.full_name).loops.list();

  console.log(repo.full_name, repo.team, loops.length);
}

console.log(total);
```

Each repository carries its `full_name`, `owner`, `name`, `team`, when it was onboarded (`onboarded_at`) and last ingested (`last_ingested_at`, `null` before the first ingest), and whether its onboarding pull request merged. A page holds 100 repositories at most; `limit` and `offset` page through the rest, and `total` says how many there are.

A person's token lists only the repositories GitHub lets that person read. A service token lists every onboarded repository.

## Get a token

A token is created by an administrator, at `POST /api/tokens`, with the scopes it needs. The answer shows the token once. Lore stores only its hash.

```bash
curl -X POST https://lore.acme.example/api/tokens \
  -H "Authorization: Bearer $LORE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "payments-bot", "scopes": ["read", "write"], "expires_in_days": 90}'
```

Give a token the smallest set of scopes its work needs. A token with `admin` passes every scope check.

## The scope each call needs

| Call | Route | Scope |
| --- | --- | --- |
| `repo.context.build` | `POST /api/context` | `read` |
| `repo.tasks.recent` | `GET /api/repo-tasks` | `read` |
| `repo.loops.list` | `GET /api/repos/{owner}/{repo}/loops` | `read` |
| `repo.loops.enable`, `repo.loops.disable` | `PUT /api/repos/{owner}/{repo}/loops/{key}` | `admin` |
| `repo.loops.resume` | `DELETE /api/repos/{owner}/{repo}/loops/{key}/pause` | `admin` |
| `repo.loops.startTicket` | `POST /api/repos/{owner}/{repo}/loops/implementation/tickets/{issue}/start` | `admin` |
| `repo.plans.list` | `GET /api/repos/{owner}/{repo}/plans` | `read` |
| `repo.plans.approve` | `POST /api/repos/{owner}/{repo}/plans/{id}/approve` | `write` |
| `repo.issues.list` | `GET /api/repos/{owner}/{repo}/issues` | `read` |
| `repo.issues.get` | `GET /api/repos/{owner}/{repo}/issues/{number}` | `read` |
| `repo.issues.create` | `POST /api/repos/{owner}/{repo}/issues` | `write` |
| `repo.issues.update` | `PATCH /api/repos/{owner}/{repo}/issues/{number}` | `write` |
| `repo.issues.addLabels` | `POST /api/repos/{owner}/{repo}/issues/{number}/labels` | `write` |
| `repo.issues.removeLabel` | `DELETE /api/repos/{owner}/{repo}/issues/{number}/labels/{label}` | `write` |
| `repo.issues.comments` | `GET /api/repos/{owner}/{repo}/issues/{number}/comments` | `read` |
| `repo.issues.comment` | `POST /api/repos/{owner}/{repo}/issues/{number}/comments` | `write` |
| `repo.issues.canWrite` | `GET /api/repos/{owner}/{repo}/collaborators/{login}/permission` | `read` |
| `repo.git.repository` | `GET /api/repos/{owner}/{repo}/git` | `read` |
| `repo.git.file` | `GET /api/repos/{owner}/{repo}/git/file` | `read` |
| `repo.git.branch` | `GET /api/repos/{owner}/{repo}/git/branch` | `read` |
| `repo.git.compare` | `GET /api/repos/{owner}/{repo}/git/compare` | `read` |
| `repo.git.commits` | `GET /api/repos/{owner}/{repo}/git/commits` | `read` |
| `repo.git.commitInfo` | `GET /api/repos/{owner}/{repo}/git/commits/{sha}` | `read` |
| `repo.git.commitFiles` | `GET /api/repos/{owner}/{repo}/git/commits/{sha}/files` | `read` |
| `repo.git.pullFiles` | `GET /api/repos/{owner}/{repo}/pulls/{number}/files` | `read` |
| `repo.git.checks` | `GET /api/repos/{owner}/{repo}/git/checks` | `read` |
| `repo.git.pulls.openForHead` | `GET /api/repos/{owner}/{repo}/git/pulls` | `read` |
| `repo.git.pulls.lastClosedForHead` | `GET /api/repos/{owner}/{repo}/git/pulls` | `read` |
| `repo.git.pulls.forHead` | `GET /api/repos/{owner}/{repo}/git/pulls` | `read` |
| `repo.git.pulls.get` | `GET /api/repos/{owner}/{repo}/git/pulls/{number}` | `read` |
| `repo.git.login` | `GET /api/repos/{owner}/{repo}/git/login` | `read` |
| `repo.git.createBranch` | `POST /api/repos/{owner}/{repo}/git/branches` | `write` |
| `repo.git.resetBranch` | `PUT /api/repos/{owner}/{repo}/git/branch` | `write` |
| `repo.git.commit` | `POST /api/repos/{owner}/{repo}/git/commits` | `write` |
| `repo.git.pulls.create` | `POST /api/repos/{owner}/{repo}/git/pulls` | `write` |
| `repo.git.pulls.update` | `PATCH /api/repos/{owner}/{repo}/git/pulls/{number}` | `write` |
| `repo.tickets.search` | `GET /api/repos/{owner}/{repo}/tickets/search` | `read` |
| `repo.knowledge.search` | `GET /api/repos/{owner}/{repo}/knowledge/search` | `read` |
| `repo.knowledge.fetch` | `GET /api/repos/{owner}/{repo}/knowledge/items` | `read` |
| `repo.trace.read` | `GET /api/repos/{owner}/{repo}/trace/{kind}` | `read` |
| `lore.projects.list` | `GET /api/repos/onboarded` | `read` |
| `lore.projects.organisation` | `GET /api/github/repositories` | `read` |
| `lore.issues.search` | `GET /api/issues` | `read` |
| `lore.memory.write`, `lore.memory.search` | `POST /api/memory` | `write` |
| `lore.episodes.write` | `POST /api/episode` | `write` |
| `lore.runs.list` | `GET /api/floor-runs` | `read` |
| `lore.runs.get` | `GET /api/assembly-runs/{id}` | `read` |
| `lore.runs.nodeLogs` | `GET /api/assembly-runs/{id}/nodes/{name}/logs` | `read` |
| `lore.runs.bag` | `GET /api/assembly-runs/{id}/bag` | `read` |
| `lore.runs.visits` | `GET /api/assembly-runs/{id}/visits` | `read` |
| `lore.runs.answerVisit` | `POST /api/assembly-runs/{id}/visits/{visitId}/answer` | `write` |
| `lore.blobs.get` | `GET /api/assembly-runs/{id}/blobs/{hash}/bytes` | `read` |
| `lore.lines.start` | `POST /api/floor/assembly-lines/{lineId}/start` | the line-start token |

A memory search needs `write` because it shares its route with the memory write.

`lore.lines.start` takes no scoped token. It takes the line-start token of your install, from inside the cluster only; see [Start a line from your service](/lore/station-services/start-a-line/).

A call made with a token that lacks the scope rejects with the code `insufficient_scope`; see [Errors](/lore/sdk/errors/).
