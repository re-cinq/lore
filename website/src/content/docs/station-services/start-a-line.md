---
title: Start a line from your service
description: Switch on line starts in the install values, give your service the line-start token, build a second floor client on lore-api, and start a line for a GitHub issue from a poller or from a station.
sidebar:
  order: 4
  label: Start a line from your service
---

This needs a release newer than 2.3.0.

Your service starts one of your lines for a GitHub issue, and lore-api takes the issue's author as the person who started the run. lore-api serves the floor's own start call for this, `POST /api/floor/assembly-lines/{lineId}/start`. A service that starts lines with `@re-cinq/floor-client` makes its start calls on a second client of the same package, built with lore-api's address and the line-start token. Each start must carry `issue_url`, and must not carry `started_by`, `entry` or `lineHash`.

The examples use the organization `acme`, the repository `acme/shop` on the GitHub host `ghe.acme.example`, the namespace `acme-stations` and the line `request-intake`.

## What you need first

- **The repository is onboarded to Lore.** A start for a repository Lore does not know is refused.
- **The line is one of yours, in your pack.** Its id is lowercase letters, digits and hyphens. A line Lore ships (`code-review`, `implementation-loop`, `issue-triage` and the others) can be started only where your pack replaces it, and then your version runs.
- **The line has an `issue_url` argument.** Every start names the issue it is for. Make it the line's subject, so a second start for the same issue joins the open run instead of opening another:

  ```yaml
  line:
    args:
      started_by:
        kind: value
      issue_url:
        kind: value
        subject: true
  ```

  Lore adds the start item `started_by` to every start it makes. Declare it among the line's `args`, as Lore's own lines do.
- **Your service runs inside the cluster.** lore-api answers this call only to a caller inside the cluster, at its Service.

## 1. Switch it on in the install values

Line starts are off by default. Six settings switch them on: three of the `lore-install` chart, and three under `lore-platform`, because a chart cannot set its subcharts' values for you. Two of those repeat the install chart's repositories and namespace, and the third names the Secret lore-api reads the token from:

```yaml
lineStart:
  enabled: true
  repos: [acme/shop]              # owner/name, at least one
  clientNamespace: acme-stations  # where your service runs; it must already exist

lore-platform:
  platform:
    lineStart:
      clientNamespace: acme-stations
  lore-api:
    lineStart:
      tokenSecret:
        name: lore-api-line-start-token
      repos: [acme/shop]
```

- **`lineStart.repos`** are the only repositories your service may start lines on. `lore-platform.lore-api.lineStart.repos` must be the same list, in the same order.
- **`lineStart.clientNamespace`** is where the chart writes your service's copy of the token. `lore-platform.platform.lineStart.clientNamespace` must name the same namespace: it lets that namespace through lore-api's network policy. Leave both empty if you keep your own Secrets and network policies.
- **`lore-platform.lore-api.lineStart.tokenSecret.name`** must be `lore-api-line-start-token`. Without it lore-api never reads the token and refuses every start.

When the settings disagree, the render stops and names the setting to fix, with `secrets.create: false` too. [When a start is refused](/lore/station-services/troubleshooting/#the-render-stops) lists the messages.

`lineStart.enabled` is the one switch, with `secrets.create` true or false. lore-api reads the token and the repositories, and its network policy lets your namespace in, from the three `lore-platform` settings alone, so while `lineStart.enabled` is `false` the render also stops when any of them is set.

**With `secrets.create: false`**, the chart writes no Secret and the settings are the same: set `lineStart.enabled: true` and `lineStart.repos`, and the matching `lore-platform.lore-api.lineStart.tokenSecret.name: lore-api-line-start-token` and `lore-platform.lore-api.lineStart.repos`. Leave both `clientNamespace` settings empty if you keep your own network policies. Create the Secret yourself, as in [You create it](#you-create-it), before the upgrade: the check before an upgrade stops when it is missing.

Then upgrade as usual.

## 2. Give your service the token

Your service presents a token of its own, the line-start token. lore-api reads it from the Secret `lore-api-line-start-token` (key `token`) in `lore-api`, and your service needs the same value in its environment as `LORE_LINE_START_TOKEN`. The token opens this one call and nothing else; see [The security model](/lore/station-services/security/).

### The chart writes it

With `secrets.create: true`, the chart's default, the chart generates the token on the first install and keeps it after. It writes it to two Secrets:

| Secret | Namespace | Key | Read by |
| --- | --- | --- | --- |
| `lore-api-line-start-token` | `lore-api` | `token` | lore-api |
| `lore-line-start-token` | `lineStart.clientNamespace` | `token` | your service |

To choose the token yourself, set `secrets.lineStartToken`, at least 32 characters. lore-api ignores a shorter token, also one in a Secret you made yourself: it logs `[line-start] ignoring … tokens in LORE_LINE_START_TOKEN` once, at error level and without the token, and with no token left it refuses every start with `401 unauthorized`. To read the one the chart generated:

```bash
kubectl -n lore-api get secret lore-api-line-start-token -o jsonpath='{.data.token}' | base64 -d
```

### You create it

With `secrets.create: false` the chart writes no Secret. Create lore-api's before the upgrade, because the check before an upgrade stops when it is missing, and give your service the same value:

```bash
token=$(openssl rand -hex 32)
kubectl -n lore-api create secret generic lore-api-line-start-token --from-literal=token="$token"
kubectl -n acme-stations create secret generic lore-line-start-token --from-literal=token="$token"
unset token
```

Your service does not have to read it from a Secret of that name. It needs the value in `LORE_LINE_START_TOKEN`, however you put it there.

### Rotating it

The token may be two tokens while you rotate it, `current,next`, each at least 32 characters. lore-api accepts either. Your service's copy holds the first one only.

lore-api and your service read the token when they start, and a changed Secret restarts neither. Restart each one after its Secret changed:

1. Set `secrets.lineStartToken: "<current>,<next>"` and upgrade. Restart lore-api: `kubectl -n lore-api rollout restart deployment/lore-api`. It now accepts both.
2. Put the new token first, `"<next>,<current>"`, and upgrade. Your service's Secret now holds the new one. Restart your service.
3. Set `secrets.lineStartToken: "<next>"`, upgrade and restart lore-api. The old token is refused.

With `secrets.create: false`, make the same changes to both Secrets yourself: lore-api's holds `current,next` during the rotation, your service's holds the token it presents.

### Switching it off

1. Set `lineStart.enabled: false`, and clear the three `lore-platform` settings: `lore-platform.lore-api.lineStart.tokenSecret.name`, `lore-platform.lore-api.lineStart.repos` and `lore-platform.platform.lineStart.clientNamespace`. The render stops while any of them is still set.
2. Upgrade, and restart lore-api: `kubectl -n lore-api rollout restart deployment/lore-api`. It no longer reads the token, and refuses every start with `401 unauthorized`.
3. Delete the token, or rotate it if you will switch line starts on again. The chart keeps the Secrets it wrote when it is switched off. lore-api's `lore-api-line-start-token` is harmless once lore-api no longer reads it, but remove your service's copy: `kubectl -n acme-stations delete secret lore-line-start-token`, or wherever your service holds `LORE_LINE_START_TOKEN`.

## 3. Build a second client

Keep the client you have for the floor, and add one for starts. Both are `@re-cinq/floor-client` clients; the second points at lore-api's Service with the line-start token:

```ts title="src/clients/floor.ts"
import { createFloorClient, serviceToken } from "@re-cinq/floor-client";

// The floor itself: reads only, never a start.
export const floor = createFloorClient({
  url: process.env.FLOOR_API_URL!,
  token: serviceToken(process.env.FLOOR_SERVICE_TOKEN!),
});

// lore-api's start call: every line this service starts goes through here.
export const starts = createFloorClient({
  url: process.env.LORE_LINE_START_URL!,
  token: serviceToken(process.env.LORE_LINE_START_TOKEN!),
});
```

From Lore 2.7.0 the first client is not needed for reads: `@re-cinq/lore-sdk` reads runs, bags, visits and blobs through lore-api with a `read` token, so the code that reads the floor holds no `FLOOR_SERVICE_TOKEN`. See [Runs](/lore/sdk/runs/).

`LORE_LINE_START_URL` is lore-api's Service inside the cluster with `/api/floor` after it:

```text
http://lore-api.lore-api.svc.cluster.local:3000/api/floor
```

The client adds `/assembly-lines/{lineId}/start` to it. Do not use lore-api's public address: a request that came through an ingress or any proxy (one that carries `X-Forwarded-For`, `X-Real-IP` or `Forwarded`) is answered `404`.

At that address lore-api answers `starts.lines.start(…)` and nothing else. Keep every other call on `floor`.

## 4. Start the line

```ts title="src/start.ts"
import { starts } from "./clients/floor.js";

const { run, joined } = await starts.lines.start("request-intake", {
  repo: "ghe.acme.example/acme/shop",
  startItems: {
    issue_url: { kind: "value", ref: "https://ghe.acme.example/acme/shop/issues/42", by: "acme-stations" },
    issue_number: { kind: "value", ref: "42", by: "acme-stations" },
    target: { kind: "git", ref: "ghe.acme.example/acme/shop@main", by: "acme-stations" },
  },
});

console.log(run.id, joined);
```

The body is the floor's start body with two fields fewer:

- **`repo`** names the repository on your install's GitHub host, as `<host>/owner/name` or `https://<host>/owner/name`. Letter case does not matter. A bare `owner/name` is refused.
- **`startItems`** are the run's start items as the floor takes them, each `{ kind, ref, by }` with `kind` one of `value`, `file` and `git`.
- **`issue_url`** is required: a `value` item holding the address of an issue, or of a pull request, in that same repository on that host (`https://ghe.acme.example/acme/shop/issues/42` or `…/pull/42`). The letter case of its scheme, host and repository does not matter; a user, a port, a query or a fragment in it is refused, except a comment link (see [Starting as a comment's author](#starting-as-a-comments-author)). Its author is the run's starter.
- **Every `git` item** names that same repository and a branch git takes, as `<host>/owner/name@branch` or `https://<host>/owner/name@branch`.
- **A `pr_url` value, a `repo` value and a value whose name ends in `_repo`** name that same repository too: `pr_url` as the address of a pull request on your host, `https://<host>/owner/name/pull/<n>` with the scheme and host in lower case, the others as `owner/name`. Lore's own service stations act on these items with Lore's App, whoever started the run, so a start that names another repository is refused.
- **No `started_by`**, in any letter case. Lore adds it: `event:<the author's GitHub id>`.
- **No `entry` and no `lineHash`.** A start through lore-api always begins at the line's entry, on its latest version.

What lore-api does, in order: it checks the token, the body, the repository against `lineStart.repos`, that the repository is onboarded and that the line is not one of Lore's. It reads the issue from GitHub: it must be open, and its author must have `write` access to the repository or above, or the repository's setting `review_below_write` must be on, in which case the run's agents get read-only access. It then starts the line on the floor, records who started the run and writes an audit record. The first check that fails ends the request, and nothing is started.

The answer is the floor's: `{ run, joined }`. `joined` is `true` when the floor already had an open run on the line's subject, the same issue, and joined it. A refusal is thrown as a `FloorProblem`, as the floor's own refusals are, with `status`, `title` (the refusal code) and `detail`. [When a start is refused](/lore/station-services/troubleshooting/) lists every code.

### Starting as a comment's author

When the person who asked for the work is not the issue's author, for example someone who approved a plan in a comment, name their comment instead: GitHub's own link to it, `https://<host>/owner/name/issues/42#issuecomment-<id>`. The run's starter is then the comment's author, `event:<their GitHub id>`. Every check above still applies to that person. The issue must be open, and the comment must:

- be on that issue or pull request's conversation (a review comment on a diff is not taken),
- never have been edited, since anyone with `write` access can edit someone else's comment,
- be at most 14 days old (`LORE_LINE_START_COMMENT_DAYS` on lore-api changes this),
- be written by a person, not by Lore's App or another bot,
- start a line your pack supplies. A line Lore runs as its own is never started this way.

lore-api records the comment's link in the audit record and writes a comment on the issue: "Lore started run `<id>` of line `<line>` as the author of `<comment link>`." A run the floor joined gets no such comment.

The token lets your service pick any recent, unedited comment by someone with `write` access. Keep the token as safe as the access it stands for.

### With the SDK

`@re-cinq/lore-sdk` makes the same call as `lines.start`, on a client built with lore-api's Service and the line-start token. The address is lore-api's own, without `/api/floor`:

```ts title="src/clients/lore-starts.ts"
import { LoreClient } from "@re-cinq/lore-sdk";

// lore-api's Service inside the cluster, such as http://lore-api.lore-api.svc.cluster.local:3000
const starts = new LoreClient({
  url: process.env.LORE_API_URL!,
  token: process.env.LORE_LINE_START_TOKEN!,
});

const { run, joined } = await starts.lines.start("request-intake", {
  repo: "ghe.acme.example/acme/shop",
  startItems: {
    issue_url: { kind: "value", ref: "https://ghe.acme.example/acme/shop/issues/42", by: "acme-stations" },
  },
});

console.log(run.id, joined);
```

A refusal rejects with a `LoreError`: its `status` is the refusal's status and its `reason` the refusal code. This client is for starts only. Lore's other routes refuse the line-start token, so the rest of your calls go through a client with a scoped token, `LoreClient.fromEnv()`.

### From a poller

A poller that finds new issues and starts a line for each is the usual way in. A `403` does not change by itself (the author lacks `write`, or the line or the repository is not allowed), so label the issue when you get one, or the poller asks again at every sweep:

```ts title="src/poller.ts"
import { isFloorProblem } from "@re-cinq/floor-client";
import { starts } from "./clients/floor.js";

type StartBody = Parameters<typeof starts.lines.start>[1];

export async function startOrLabel(
  body: StartBody,
  addLabel: (label: string) => Promise<void>,
): Promise<void> {
  try {
    await starts.lines.start("request-intake", body);
    await addLabel("intake: started");
  } catch (error) {
    if (isFloorProblem(error) && error.status === 403) {
      await addLabel("intake: refused");
    }
  }
}
```

[A complete example](/lore/station-services/example/) has the whole poller.

### From a station that hands work to the next line

A station of one line can start the next line. Start it through `starts`, never with `tools.start`, and name the issue again: the new run's starter is that issue's author, read again, not the starter of the run the station is in.

```ts title="src/stations/request-hand-off.ts"
import { defineStation } from "@re-cinq/floor-station";
import { starts } from "../clients/floor.js";

defineStation("request-hand-off", async (brief) => {
  const target = brief.needs.target; // https://ghe.acme.example/acme/shop@main
  const { run } = await starts.lines.start("request-build", {
    repo: target.slice(0, target.indexOf("@")),
    startItems: {
      issue_url: { kind: "value", ref: brief.needs.issue_url, by: "request-hand-off" },
      target: { kind: "git", ref: target, by: "request-hand-off" },
    },
  });

  return { outcome: "success", produced: { next_run: run.id } };
});
```

The station declares `issue_url` and `target` among its needs and `next_run` among what it produces. A refusal is thrown, so the visit fails with it.
