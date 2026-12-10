---
adr_number: 56
title: "A station service reaches the floor and GitHub through lore-api, with a scoped token"
status: accepted
date: 2026-12-10
deciders: ["Platform Engineering"]
domains: [authentication, authorization, lore-api, sdk, github, floor, security]
---

# ADR-056: A station service reaches the floor and GitHub through lore-api, with a scoped token

**Status**: Accepted on 2026-12-10.
**Date**: 2026-12-10
**Deciders**: Platform Engineering

It amends ADR-054, section 4: the table of callers that are not people gains a row for a station service that is not Lore's.

---

## Context

A station service is one process that serves the `kind: service` stations of an install's own assembly lines. It is written by the install's owner, not by Lore. Since `specs/machine-callers-own-credentials` FR-634 it starts its lines through lore-api, on a token that opens that one call. Everything else it does goes around Lore:

- **Floor reads.** It reads runs, their bags, visits and blobs from the floor with `FLOOR_SERVICE_TOKEN`. That token is an administrator credential for the whole floor: it can change lines, schedules and agent definitions.
- **GitHub work.** It reads and writes issues, comments, branches, commits and pull requests with a GitHub token of its own.

ADR-054 gives every caller that is not a person a credential for its one job. It names no such credential for a station service. Two things are undecided there:

1. **Which GitHub identity writes.** ADR-054 section 3 says a change asked for by a caller that is not a person is made as Lore's App. It was written for Lore's own callers.
2. **Which repositories the token reaches.** A token minted at `POST /api/tokens` carries scopes and no repository. Lore's two repository guards check people and CI identities only, so such a token passes on every repository a request names and on every run of the floor.

## Decision

- **One credential.** A station service holds `LORE_API_URL` and a token minted at `POST /api/tokens` with the scopes it needs: `read` for reads, `write` for changes. It needs no floor token and no GitHub token. `@re-cinq/lore-sdk` calls lore-api only; it never calls the floor or GitHub. ([validated by imports nothing but zod and its own files, and Node built-ins only in the fake Lore's server and command @fe12fc65](../libs/sdk/src/package-boundary.test.ts#L31), [validated by the migration note maps a floor or GitHub call to every issue, git, blob and visit call of the client, and names no call the client lacks @bf654d6c](../scripts/ci/sdk-docs.test.mjs#L452))

- **Lore's App writes.** Every GitHub change lore-api makes for such a token is made by Lore's GitHub App, as ADR-054 section 3 already says for callers that are not people. GitHub shows the App as the author. So that the change can be traced to its caller, each one writes a `pipeline.audit_log` row of type `github_write` that names the token, the route and what was changed. ([validated by writes one github_write entry actor token:acme-stations for a minted token named acme-stations @2c672372](../apps/lore-api/src/transport/http/github-write-audit.test.ts#L13))

- **People stay visible.** A station service reads people's decisions from issue comments. The comment read returns every comment with its author's login and GitHub numeric id, and leaves none out. ([validated by lists acme/app#12's comments as the facade answers them, a bot's included @6399bcec](../apps/lore-api/src/transport/routes/repos/story-issue-routes.test.ts#L150))

- **Onboarded repositories only.** On the routes this decision adds, a minted service token reaches every onboarded repository and no other. A request for a repository that is not onboarded, or for a run, a visit or a blob of one, is answered `404`. The one route that names repositories outside that set is the organisation's repository list, which gives names, visibility and whether each is onboarded, and opens nothing. ([validated by answers a minted token 404 run not found for run-secret in other/secret, which is not onboarded, and runs no handler @da34aa2c](../apps/lore-api/src/transport/http/run-repo-guard.test.ts#L185))

- **A blob is read through its run.** The floor stores a blob by its hash and does not record which run it belongs to. lore-api serves a blob only for a run that refers to it, from a start item, a bag item, a visit's needs or what a visit produced. The read names the run, and the run's repository is checked like any other. ([validated by answers null for a hash the run does not refer to, without reading the blob @07862ade](../apps/lore-api/src/work/floor/floor-run-blob.test.ts#L224))

- **Answering a waiting visit.** A `write` token may answer a visit that is open, in a run of a line that is not one Lore ships. lore-api sets the run and the visit in the event itself, accepts only the event names that answer a visit, and passes the caller's dedupe key to the floor, so a repeated answer is delivered once. ([validated by posts visit v-2 of run-1's answer approved as station_run.reported by lore, its dedupe key answer-1 scoped to the visit, and returns the event's deadAt, droppedAt and lastError @8dcfc6a8](../apps/lore-api/src/work/floor/floor-visit-answer.test.ts#L112), [validated by refuses $label with the matching refusal and posts nothing @34dbc693](../apps/lore-api/src/work/floor/floor-visit-answer.test.ts#L178))

- **Changes that rewrite history are guarded.** Resetting a branch to a commit and committing file changes need `write` and are refused on the repository's default branch. GitHub's own branch rules still apply to every other branch. ([validated by answers 403 and resets nothing for the default branch main @1a4834ef](../apps/lore-api/src/transport/routes/repos/git-write-routes.test.ts#L217), [validated by answers 403 and commits nothing to the default branch main @f54c0abe](../apps/lore-api/src/transport/routes/repos/git-write-routes.test.ts#L267))

- **Storing a blob is not offered.** A station stores bytes with `tools.produce` of `@re-cinq/floor-station`, during its visit. Lore adds no second way. ([validated by the migration note says the worker of floor-station still takes FLOOR_SERVICE_TOKEN and that a station stores bytes with tools.produce @ddac36ac](../scripts/ci/sdk-docs.test.mjs#L466))

- **Refusals are logged without secrets.** A refusal on these routes logs one line with the status, the reason and the route, as the line start does. It logs neither the token nor the request body. ([validated by logs one line `refused 404 repo_not_onboarded` naming the route, not the token or run id, for a minted token on run-secret @5dc8d6f6](../apps/lore-api/src/transport/http/run-repo-guard.test.ts#L247))

## Alternatives Considered

**The App writes, on behalf of a named person.** The caller would name a GitHub login with each change, and Lore would check that person's access and record them. It ties each change to a person, but a station service often acts on a timer or on an event with no person behind it, and a login passed by the caller proves nothing about who asked.

**The caller's own GitHub token, passed through Lore.** Changes would carry the install owner's identity. The service would still hold a GitHub credential, which is what this decision removes, and Lore would handle a token it cannot scope.

**A list of repositories set when the token is minted.** It is the narrowest bound. It needs a migration, a change to both guards and a way to edit the list, and no install has asked for a token narrower than its onboarded repositories. It can be added later without changing a route.

**Leaving a service token unbound.** It needs no work, and the rule that a token reaches only repositories it may read would then mean nothing for these tokens.

## Consequences

- A station service no longer needs `FLOOR_SERVICE_TOKEN` to read. A leak of its Lore token opens the onboarded repositories at the token's scopes; it cannot change a line, a schedule or an agent definition.
- Lore's App needs the permissions these changes use on every repository it is installed on: contents, issues and pull requests write, which agent runs already require.
- A commit or a comment made for a station service is the App's on GitHub. Who asked is in the audit log, not on GitHub.
- The bound applies to the routes this decision adds. Routes that existed before keep their behaviour for a service token until they are moved under the same check.
- The SDK's version is Lore's. Each method says in the changelog which Lore version it needs, and an older SDK keeps working: existing answers only gain fields.
