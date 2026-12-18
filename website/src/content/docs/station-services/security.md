---
title: The security model
description: The three credentials a station service and its runs use and what each opens, the rules that decide a run's git credential, what a leaked line-start token can and cannot do, and what Lore records.
sidebar:
  order: 5
  label: The security model
---

This describes the releases after 2.3.0.

## Three credentials

| Credential | Held by | Opens |
| --- | --- | --- |
| `FLOOR_SERVICE_TOKEN` | your service, and Lore's own services | The whole floor, as an administrator: claiming and reporting visits, reading runs, and changing lines, schedules and agent definitions. A run a floor schedule starts gets git credentials with no person checked. See [If the floor's service token leaks](#if-the-floors-service-token-leaks). |
| `LORE_LINE_START_TOKEN` | your service | One lore-api call, from inside the cluster: start a line that is not one of Lore's, on a repository listed in `lineStart.repos`, for an open issue or pull request there. |
| the git credential of a run | the agent's pod, minted for each request | The run's one repository, at the level of the run's starter. |

Neither token is a GitHub credential. Your service never holds the credential its runs' agents clone with: the floor asks lore-api for it on each agent visit, and lore-api decides.

The floor's service token is the more powerful of the two. The limits of the line-start token below bound a service that holds the line-start token alone; they do not bound a service that also holds the floor's service token.

## Reading the floor without the floor's service token

From Lore 2.7.0 your service reads runs, bags, visits and blobs through lore-api with a Lore API token that holds only `read`, and answers a waiting visit with one that also holds `write`: see [Runs](/lore/sdk/runs/). Such a token is no floor credential. It reaches the runs of onboarded repositories only, changes no line, schedule or agent definition, and answers a visit only on a line that is not one of Lore's. lore-api logs each of its refusals as `[station-service] refused <status> <reason> for <route>`, with neither the token nor the body.

The worker that claims and reports your stations' visits, `@re-cinq/floor-station`, still takes `FLOOR_SERVICE_TOKEN`. A service that only reads the floor and starts lines needs no floor credential at all. [Move to the SDK](/lore/station-services/migrate-to-the-sdk/) maps each floor and GitHub call to the SDK method that replaces it.

## The rules

1. **A run gets a git credential only when lore-api recorded who started it**, or when the floor says one of its own schedules started it. A run your service starts with `lines.start` directly on the floor, or with `tools.start`, has neither, so its agents are refused at clone with `403 run_start_unknown`. This is why starts go through lore-api; it is not a limit on what the floor's service token can do.
2. **The starter of a run your service starts is the author of the issue its `issue_url` names**, or of the pull request, read from GitHub by lore-api as Lore's App. Your service cannot name a starter: a `started_by` start item, in any letter case, is refused.
3. **The author's access is checked at the start and again at every credential request.** When the author no longer has `write` access, the next request is refused and the run is cancelled, or, where `review_below_write` is on, it gets a read-only credential.
4. **An author below `write` is refused at the start**, unless the repository's setting `review_below_write` is on. Then the run starts, and every credential its agents get is read-only, whatever access its stations ask for.
5. **The issue must be open**, and an issue that Lore's own App opened is refused: no person filed it.
6. **Lore's own lines cannot be started this way**, nor a line whose id is not lowercase letters, digits and hyphens. A line named like one of Lore's can be started only where your pack replaces it, and then your version runs.
7. **Only the listed repositories.** The repository must be in `lineStart.repos`, and onboarded. The issue, every `git` start item, and every `pr_url`, `repo` or `*_repo` value must name that same repository, and a `git` item must name a branch git takes. Every credential the run gets names that one repository. The starter check decides the run's git credential only; if a line names one of Lore's own service stations, that station acts with Lore's App, so lore-api refuses a start that names any other repository.
8. **Only from inside the cluster.** lore-api's Service is of type `ClusterIP`, as the chart sets it, and lore-api answers `404`, before it reads the token, to a request that carries `X-Forwarded-For`, `X-Real-IP` or `Forwarded`, as one through the ingress does. With network policies on, the namespaces let through to lore-api are the ingress controller's, the floor's, Lore's own (`lore-api`, `lore-ui`, `lore-stations`) and the one in `lore-platform.platform.lineStart.clientNamespace` when it is set. `clientNamespace` is admitted to lore-api's whole port, not only this route: its pods can reach every lore-api route, each behind its own credential. For a pod in one of those namespaces that sends no such header, the token is the only barrier to this route.
9. **The token opens this call only.** lore-api's other routes do not take it, and no other credential opens this call: not a person's session, not an API token, not the stations' token, not the floor's service token.
10. **A start never begins elsewhere than the line's entry, or on an older version of the line.** A body that names `entry` or `lineHash` is refused.
11. **A run Lore cannot vouch for is not handed back.** When the floor joins a start to an open run whose start Lore did not record, such as one started directly on the floor, the start is refused with `409 run_not_recorded`, since that run's agents would be refused at clone.

## If the line-start token leaks

Someone who holds it, and can reach lore-api's Service from a namespace that is let in, can:

- start any of your lines, on a repository listed in `lineStart.repos`, in the name of the author of any open issue or pull request in that repository whose author has `write` access (or any author, read-only, where `review_below_write` is on);
- choose the run's start items: the values its agents read, and which branch of that repository they work on;
- start many runs. lore-api does not require `issue_url` to be the line's subject, so on a line whose subject is something else every start opens a new run. Nothing counts starts per token: the only bound is lore-api's general rate limit, 200 requests a minute from one source address. Every run spends model credit.

The run's agents then get the access their stations ask for, up to that author's level, in that one repository. A line whose agents push code can push in that author's name.

Declare `issue_url` as the subject of every line your service starts (`subject: true` under the line's `args`), so a second start for the same issue joins the open run instead of opening another.

With the line-start token alone, they cannot:

- start one of Lore's own lines;
- name the starter, or start a run for a closed issue;
- reach a repository that is not listed, or point a `git` start item, `pr_url`, `repo` or `*_repo` value at another repository;
- use it from outside the cluster: through the ingress it is answered `404`, and lore-api's Service is not exposed otherwise unless you expose it;
- call any other lore-api route, or the floor;
- get a GitHub credential themselves.

Replace a leaked token as in [Rotating it](/lore/station-services/start-a-line/#rotating-it), without the step that keeps the old one: set the new token alone and restart lore-api and your service.

## If the floor's service token leaks

`FLOOR_SERVICE_TOKEN` is an administrator's credential for the floor: the floor's one service token, the same value Lore's own services hold. Whoever holds it can change lines, schedules and agent definitions on the floor, including the prompt and the image of the agents Lore's own lines run. lore-api takes the floor's word that one of its schedules started a run, and gives that run the access its stations ask for in its repository, with no person checked. It is the more powerful of the two tokens, and the line-start token's limits do not bound a service that holds both.

- Give it only to a service you trust as you trust Lore's own stations.
- Keep that service's namespace tight: few people and workloads who can read its Secrets or exec into its pods.
- Your service's copy does not follow a rotation of the floor's token. Copy it again after one, or the service stops claiming visits.

## What Lore records

- **Every start** writes a row to lore-api's audit log, `pipeline.audit_log`, with the event type `line_start`, the repository, the line, the issue number, the GitHub id of that issue's author and the run's id. A start the floor joined to an open run is audited with the author of the issue this start named, which can differ from the run's starter: the run's starter is the one recorded when the run was first started.
- **Every refusal** is logged by lore-api as `[line-start] refused <status> <code> for "<line id>"`, with neither the token nor the body.
- **Every credential request** of the run's agents is decided as for a run Lore started from a GitHub event.
