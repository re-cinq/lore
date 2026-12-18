---
title: When a start is refused
description: Every answer lore-api gives a refused line start, what it means and what to change, the run_start_unknown refusal at clone, and the messages that stop the install's render.
sidebar:
  order: 8
  label: When a start is refused
---

This describes the releases after 2.3.0.

A refusal the route answers is a problem document (`application/problem+json`) with `type`, `title`, `status` and `detail`. `title` is Lore's refusal code, except for a refusal of the floor that lore-api passes on, which carries the floor's own title and detail. `@re-cinq/floor-client` throws it as a `FloorProblem` with the same fields. lore-api also logs each one as `[line-start] refused <status> <code> for "<line id>"`. The `404` of a proxied request and the `429` of the rate limit are neither problem documents nor logged that way.

lore-api checks a start in the order of the table, `500` and `429` aside, and stops at the first refusal. A refused start starts nothing and records nothing, except a `500` that came after the run had started (see its row).

## The refusals

| Status and code | What it means | What to change |
| --- | --- | --- |
| `404`, not a problem document | The request came through an ingress or a proxy: it carries `X-Forwarded-For`, `X-Real-IP` or `Forwarded`. Or lore-api runs release 2.3.0 or older, which has no such route. | Call lore-api's Service, `http://lore-api.lore-api.svc.cluster.local:3000/api/floor`, with nothing between your service and it that adds those headers, such as a mesh sidecar. Upgrade Lore. |
| `401 unauthorized` | The bearer is not the line-start token, or lore-api has none. lore-api ignores a token shorter than 32 characters, and logs `[line-start] ignoring … tokens in LORE_LINE_START_TOKEN` once when it does. | Give your service the value of `lore-api-line-start-token` as `LORE_LINE_START_TOKEN`. Set `lore-platform.lore-api.lineStart.tokenSecret.name: lore-api-line-start-token`. After a rotation, restart lore-api and your service. |
| `400 invalid_body` or `413 invalid_body`, "The body must be a JSON object within the size limit." | The body is not JSON, or is larger than 1 MiB (`413`). | Send the start body as JSON. |
| `400 invalid_body` | The body is not a start lore-api takes. The `detail` says which part; see [the table below](#400-invalid_body). | Fix that part of the body. |
| `503 no_floor` | lore-api has no floor configured. | Check that lore-api has `FLOOR_API_URL` and `FLOOR_SERVICE_TOKEN`. |
| `403 repo_not_allowed` | The repository is not in lore-api's list, `lore-platform.lore-api.lineStart.repos`, or the list is empty. | Add it to `lineStart.repos` and `lore-platform.lore-api.lineStart.repos`, and upgrade. |
| `404 repo_not_onboarded` | Lore does not know the repository. | Onboard it. |
| `403 line_not_allowed` | The line is one Lore ships and your pack does not replace it, or its id is not lowercase letters, digits and hyphens. Or the start names a comment, and the line is not one your pack supplies. | Start a line of your own pack, with such an id. To start a line Lore ships, put your version of it in the pack and check the Pack card lists it. |
| `404 issue_not_found` | GitHub answered `404` or `410` for the issue or pull request of that number in the repository: there is none, it was deleted, or Lore's App cannot see it. | Check `issue_url`, and that the App is installed on the repository. |
| `403 issue_closed` | The issue or pull request is closed. | Start runs for open issues only. A station that hands work to the next line must do so before the issue is closed. |
| `403 starter_below_write` | The issue's author, or the comment's author when the start names a comment, has no `write` access to the repository, and its `review_below_write` setting is off. Or GitHub names no author, or the issue was opened by Lore's own App: these two are refused before the setting is read, so `review_below_write` does not help. | Have someone with `write` access open the issue, or give its author `write` access. Where a read-only run is enough for the line, switching the repository's `review_below_write` on lets an author below `write` start it. |
| `404 comment_not_found` | `issue_url` names a comment GitHub has no such comment for, or one on another issue. | Use the comment's own link, copied from GitHub, of a comment on the issue the start is for. |
| `403 comment_edited` | The comment was edited after it was written. | Ask its author to write a new comment, and start from that one. |
| `403 comment_stale` | The comment is older than 14 days, or than `LORE_LINE_START_COMMENT_DAYS`. | Ask its author to confirm in a new comment. |
| `503 github_unavailable` | GitHub could not be read for the issue, for the author's access to the repository, or for whether the author is Lore's App: it answered with an error other than `404` or `410` for the issue, such as a `5xx`, a rate limit, or a `401` or `403` refusing Lore's App, or it did not answer. | Try again later. If it lasts, check that Lore's App is installed on the repository and that its credentials are valid. |
| the floor's own status and code | The floor refused the start, for example `400` with "no line named …" for a line it does not have, or a required start item missing. | Check that your pack has been applied and that the line's arguments are all in the start. |
| `409 run_not_recorded` | The floor joined the start to a run already open on the same subject, and Lore holds no record of who started that run. It was started another way than through lore-api; or its start through lore-api could not be recorded and Lore could not cancel it either; or this start came in the moment before Lore cancelled such a run. Its agents would be refused at clone. | Cancel that run on the floor, then start again. In the last case the run is already cancelled: simply start again. |
| `500 internal_error` | lore-api could not finish the start. Its log has `[line-start] failed to start "<line id>"` and the cause: the floor refused lore-api's own token, Lore's own lines or its database could not be read, the record of who started the run could not be written after the floor had started it, or the audit record could not be written after that. | Read lore-api's log. After a failed audit record, a second start for the same issue joins the run. After a failed start record, lore-api cancels the run this start had just created (its log has `[line-start] the start of run <id> … could not be recorded, so the run is cancelled`), so the next start begins a fresh run. If that cancel failed too, the log also says `could not be cancelled`: the run is open with no record, a second start is refused with `409 run_not_recorded`, so cancel the run on the floor and start again. |
| `429`, `{"error":"rate limit exceeded"}` | More than 200 requests a minute came from your service's address. | Start fewer runs at a time. |

### 400 invalid_body

| `detail` | What to change |
| --- | --- |
| The body must name a repo and start items of kind value, file or git. | Send `repo`, and `startItems` whose items each have `kind` (`value`, `file` or `git`), `ref` and `by`. |
| An outside start always begins at the line's entry on its latest version, so the body may not name entry or lineHash. | Leave out `entry` and `lineHash`. |
| The start items may not name started_by: Lore takes the starter from the issue's author. | Leave out `started_by`. Lore adds it. |
| The repo must name a repository on this GitHub host as &lt;host&gt;/owner/name. | Write `repo` as `ghe.acme.example/acme/shop` or `https://ghe.acme.example/acme/shop`, on your install's GitHub host. |
| Every git start item must name the repository the line starts on. | Point every `git` item at the repository in `repo`, as `<host>/owner/name@branch`. |
| Every git start item must name a branch git takes, as &lt;host&gt;/owner/name@branch. | Name a branch after the `@` that `git check-ref-format --branch` accepts, other than `HEAD` (in any letter case), the lone `@`, or one starting with `refs/`, and at most 255 characters: not empty, with no whitespace or control characters, none of `~ ^ : ? * [ \`, no `..` or `@{`, no `//` and no part starting with `.`, not starting with `-` or `/`, and not ending with `/`, `.` or `.lock`. |
| Every start item that names a repository (pr_url, repo or a name ending in _repo) must name the repository the line starts on, and pr_url must be a pull request address on this GitHub host. | Point `pr_url` at a pull request of the repository in `repo`, as `https://<host>/owner/name/pull/<n>` with the scheme and host in lower case, and write a `repo` or `*_repo` value as that repository's `owner/name`. |
| The start items must carry an issue_url value naming an issue or pull request on this GitHub host. | Add `issue_url` as a `value` item holding `https://<host>/owner/name/issues/<n>` or `…/pull/<n>`. |
| The issue_url names a repository other than the repo the line starts on. | Start the line on the issue's repository. |

## A run's agents are refused at clone

The run starts, and every agent visit fails when it clones. lore-api's log has:

```text
[git-credential] refused 403 run_start_unknown for <repository> (<access>)
```

The run was started directly on the floor, with the floor's service token or with `tools.start` from a station, so Lore has no record of who started it. Lore gives a git credential only to a run whose start it recorded. Since release 2.0.0 this is refused on purpose.

Start the line through lore-api instead: [Start a line from your service](/lore/station-services/start-a-line/). A run already open for the same issue was started the old way: cancel it, or the next start through lore-api is refused with `409 run_not_recorded`.

## Your service cannot reach lore-api

The connection times out or is refused. With network policies on, lore-api admits your namespace only when `lore-platform.platform.lineStart.clientNamespace` names it. Set it, with `lineStart.clientNamespace`, and upgrade.

## The render stops

The install's render stops, with `secrets.create: false` too, when the line-start settings do not agree. The message names the setting:

| Message | What to change |
| --- | --- |
| `lineStart.repos must name at least one owner/name when lineStart.enabled` | List at least one repository. |
| `lineStart.enabled also needs lore-platform.lore-api.lineStart.tokenSecret.name: lore-api-line-start-token, or lore-api never reads the token` | Set that value. |
| `lineStart.enabled also needs lore-platform.lore-api.lineStart.repos equal to lineStart.repos, or lore-api accepts other repositories than the ones named` | Make the two lists the same, in the same order. |
| `lineStart.clientNamespace also needs lore-platform.platform.lineStart.clientNamespace set to the same namespace, or its network policy rule is missing` | Set both to the same namespace, or both empty. |
| `lore-platform.lore-api.lineStart.tokenSecret.name is set while lineStart.enabled is false: set lineStart.enabled: true to switch line starts on, or clear it to keep them off`, and the same for `lore-platform.lore-api.lineStart.repos` and `lore-platform.platform.lineStart.clientNamespace` | `lineStart.enabled` is the one switch. Set it to `true`, with `lineStart.repos`, to switch line starts on, or clear the setting named to keep them off. |
| `secrets.lineStartToken: every comma-separated token must be at least 32 characters, and none may be empty` | Use tokens of at least 32 characters, with no empty item between the commas. |
| `lineStart.repos entry "<entry>" is not owner/name (no comma, whitespace or extra slash)` | Write each entry as `owner/name`. |

With `secrets.create: false`, the check before an upgrade also stops when lore-api's Secret `lore-api-line-start-token` is missing. Create it first: [You create it](/lore/station-services/start-a-line/#you-create-it).
