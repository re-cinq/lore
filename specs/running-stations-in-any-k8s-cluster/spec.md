# Feature Specification: Running Stations in Any Kubernetes Cluster

| Field     | Value                                          |
|-----------|------------------------------------------------|
| Feature   | Running Stations in Any Kubernetes Cluster     |
| Branch    | (unassigned)                                   |
| Status    | In Progress                                    |
| Created   | 2026-08-26                                     |
| Owner     | Platform Engineering                           |
| Builds on | [ADR-049](../../adrs/ADR-049-external-floor.md) |

Running Stations in Any Kubernetes Cluster lets an admin connect a cluster Lore does not own (a developer's minikube, a customer cluster, a GPU box) to a floor, see every cluster that runs Lore's agents, pause one and remove one, from one page in Lore. The floor owns the clusters; Lore is the place a person manages them.

## Problem Statement

Agents run on the external floor (ADR-049). A cluster joins a floor by running the floor chart's cluster agent, which registers itself with `PUT /clusters/{id}` every minute and claims the visits whose tags it offers. The floor never connects to a cluster: the cluster connects to the floor.

Lore lost its Clusters page on 2026-10-02, when its own cluster agent was deleted with the engine Lore used to run itself, and nothing replaced it. Today:

- A person cannot see which clusters run Lore's agents. The floor's `GET /version` lists only the clusters seen in the last five minutes, without their tags, and no Lore page shows even that.
- Connecting a cluster means installing the floor chart by hand with the floor's one service token, which opens every floor route: whoever runs the cluster can start and cancel runs, rewrite agents, and register as any other cluster.
- A cluster cannot be paused or removed. A dead cluster keeps receiving agent-definition events and stays in the floor's tables forever.
- A cluster's credential cannot be replaced. A cluster that registers with the service token has no way to a token of its own, and a leaked credential means rotating the service token for every cluster at once.
- Lore's install keeps the floor API inside the cluster, so no other cluster can reach it.

Lore will drive more than one floor later, each running its own version, so a cluster must record which floor it joined from the start.

## Rationale

- The floor owns every cluster: its token, tags, liveness and pause. Lore keeps only which floor each cluster joined and who connected it.
- A cluster connects to a floor; the floor never calls a cluster. Lore has no path into a cluster either, so there is no restart: restarting a cluster agent is done with `kubectl` in that cluster.
- A floor is named by its public URL, the address a cluster agent dials.
- One action, issuing a token for a cluster that exists, both rotates a cluster's token and moves a cluster off the service token. The token it replaces works until the new one is used, so neither needs a moment without a credential.
- The floors lookup, the clusters store and the list, connect, pause and remove work live in `libs/shared`, in folders this change adds (a floors lookup beside the floor client, a clusters store under the project adapters, the cluster work, and the pure install-command rules). lore-api's routes only relay them, so the stations service or the MCP adapter can reuse the same work.

## Requirements

### What the floor provides

- **FR1**: The floor MUST mint a token for one cluster when the cluster is created with its id and tags, return it once, and store only its SHA-256.
- **FR2**: A cluster's token MUST reach only the routes its cluster agent uses: registering its own id, claiming events, acknowledging and failing the events it claimed, and reading and reporting agent-definition recipes. Every other floor route MUST refuse it.
- **FR3**: A cluster's token MUST NOT register another cluster id or add tags beyond those the cluster was created with, and a claim made with it MUST offer only the cluster's own tags and `cluster:<id>`.
- **FR4**: The floor MUST list every cluster, offline ones included, each with its tags, when it was created, when it was last seen, whether it is live, whether it is paused, its cluster agent's build, its agent subsystem and the models it can run.
- **FR5**: A paused cluster MUST claim no new visits, MUST keep registering, and MUST finish the visits it already holds. A cluster agent MUST name its cluster on every claim, so a cluster that still uses the service token can be paused too.
- **FR6**: Removing a cluster MUST delete it with what it holds, MUST make its token stop working, and MUST stop agent-definition events and agent presence from counting it.
- **FR7**: The floor chart MUST install a cluster agent that reads a cluster's own token from a Secret, and an install with the api off MUST need neither the api's Secret nor database values.

### Floors and clusters in Lore

- **FR8**: Lore MUST know its floors by public URL. Today it knows one, reached through `FLOOR_API_URL` and `FLOOR_SERVICE_TOKEN`, and this change names its public URL `LORE_FLOOR_PUBLIC_URL` (FR26). A second floor MUST be addable by configuration alone, with no schema or route change. ([validated by returns an empty list and null from floorAt when no floor is configured @cf0f8c6e](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L19), [validated by returns an empty list when LORE_FLOOR_PUBLIC_URL is unset even when the floor API credentials are set @b0ddd5d6](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L24), [validated by lists the configured floor by LORE_FLOOR_PUBLIC_URL and returns its client from floorAt while answering null for any other URL @e058e95a](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L32), [validated by knows no floor when LORE_FLOOR_PUBLIC_URL is set but %s](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L53), [validated by answers null from floorAt for the lookalike URL %j](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L66), [validated by adds a second floor through LORE_FLOORS configuration alone and routes each public URL to its own floor API and service token @d91a9cd8](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L81), [validated by refuses LORE_FLOORS when %s](../../libs/shared/src/outbound/floor/floors.acceptance.test.ts#L137))
- **FR9**: Lore MUST keep one `lore.clusters` row per cluster it knows, holding the floor URL, the cluster id, who connected it and when, keyed on the floor URL and the cluster id. The floor stays the source of truth for everything else about the cluster. ([validated by inserts a cluster row, lists it, and finds it by id while returning null for an unknown id @ad6f8479](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L66), [validated by inserts idempotently when the same (floorUrl, id) key is inserted twice @c56fec2f](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L89), [validated by keeps the first creator when another caller inserts the same (floorUrl, id) key @b4046bcc](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L111), [validated by removes nothing when the id exists only on another floor @e5d5699f](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L137), [validated by keeps one row per (floorUrl, id) across two floors and removes only the named pair @1521e936](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L156), [validated by refuses a row with %s](../../libs/shared/src/outbound/project/clusters/clusters.acceptance.test.ts#L221))
- **FR10**: A cluster found on a known floor with no `lore.clusters` row (the floor's own cluster, or one installed by hand) MUST be listed with its floor URL and MUST get its row the first time Lore lists it.
- **FR11**: Connecting a cluster to a floor URL Lore does not know MUST be refused with `422 unknown_floor`, before anything is asked of a floor.
- **FR12**: A cluster id that is not a DNS label MUST be refused before anything is asked of a floor.

### API

- **FR13**: `GET /api/clusters` (scope `read`) MUST answer every cluster of every known floor, each with its floor URL, the floor's version and what the floor reports about it (FR4).
- **FR14**: `GET /api/clusters/floors` (scope `read`) MUST answer the known floors, each with its public URL and version.
- **FR15**: `POST /api/clusters` (scope `admin`) with `{id, tags, floor_url}` MUST create the cluster on that floor, write its row, and answer the cluster with its install command. The token MUST appear only in that one answer and MUST never be logged or stored by Lore.
- **FR16**: `PUT /api/clusters/:id/paused` and `DELETE /api/clusters/:id` (scope `admin`) MUST act on the floor the cluster's row names. Removing a cluster MUST also delete its row.
- **FR17**: Every cluster route MUST answer `503 no_floor` on a deployment with no floor configured.

### Install command

- **FR18**: The install command MUST create the cluster's token Secret and install the floor chart at the version of the floor the cluster joins, with the api off, the floor's public URL, the cluster id and the cluster's tags, so the cluster agent runs the same version as its floor.
- **FR19**: When a floor has no public URL, connecting a cluster to it MUST be unavailable, and the answer MUST say why.

### The page

- **FR20**: The web UI MUST have a Clusters page at `/clusters`, linked from the sidebar's Work group beside Agents.
- **FR21**: The page MUST show one row per cluster: its name, floor, floor version, tags, whether it is live or offline, whether it is paused, when it was last seen, its cluster agent's build and agent subsystem, and the models it can run.
- **FR22**: An admin MUST be able to connect a cluster from the page: a name, tags and a floor chosen from the known floors (Lore's own by default) in, the install command out, shown once with a warning that it carries a credential, and a button that copies it.
- **FR23**: An admin MUST be able to pause and resume a cluster from its row.
- **FR24**: An admin MUST be able to remove a cluster from its row after confirming a second time, and the confirmation MUST warn that a live cluster stops working.

### Reaching the floor from another cluster

- **FR25**: The install chart MUST offer an ingress for the floor API with its public URL, off by default, so an install that does not turn it on renders exactly what it rendered before. ([validated by renders no floor API Ingress and no LORE_FLOOR_PUBLIC_URL when off by default @d3a5b828](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L266), [renders the exact same install and platform chart contracts as before when floor ingress is off @857df692](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L290), [renders a floor API Ingress at the host of floor.publicUrl targeting lore-floor-api when enabled @ed4d8984](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L316), [renders annotations, clusterIssuer, ingressClassName, tlsSecretName, and a port-stripped host when configured @dafff3aa](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L365), [omits spec.tls on the floor API Ingress when floor.publicUrl uses http @c5b864cc](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L407), [carries LORE_FLOOR_PUBLIC_URL on lore-api from floor.publicUrl when enabled @53bdf8c9](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L423), [fails to render when floor ingress is enabled without a matching floor.publicUrl and lore-platform.lore-api.floor.publicUrl @e95c2d42](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L436), [fails to render when floor.publicUrl has no valid http or https host @2952c63a](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L453), [fails to render when floor.publicUrl or lore-platform.lore-api.floor.publicUrl is set while floor.ingress.enabled is false @788b41f6](scripts/ci/chart-compat/floor-api-ingress.acceptance.test.mjs#L480))
- **FR26**: The internal cluster's floor MUST be reachable at a public URL, and Lore's values MUST name it as `LORE_FLOOR_PUBLIC_URL`.

### Documentation

- **FR27**: The install guide MUST say how to connect another cluster: open the network path to the floor, connect it from the Clusters page, run the command against the other cluster, and see it go live.

### Replacing a cluster's token

- **FR28**: The floor MUST mint a new token for a cluster that exists, return it once, and store only its SHA-256. An unknown cluster id MUST be refused.
- **FR29**: A cluster's previous token MUST keep working until a request first authenticates with the new one, and MUST stop working then, so a running cluster never loses its credential while its Secret is being replaced. The request that issues the token MUST be able to ask that the previous token stop working at once.
- **FR30**: A cluster that registers with the service token MUST get its first token the same way, limited to the tags it holds when the token is issued (FR3), and MUST keep working on the service token until its cluster agent is upgraded to read the new one. The floor's list (FR4) MUST say whether each cluster has a token of its own.
- **FR31**: `POST /api/clusters/:id/token` (scope `admin`) MUST issue the token on the floor the cluster's row names and answer the command that replaces the cluster's token Secret and upgrades its cluster agent to read it (FR18), taking an optional `revoke_previous`. The token MUST appear only in that one answer and MUST never be logged or stored by Lore.
- **FR32**: The page MUST mark a cluster that has no token of its own, and an admin MUST be able to issue or rotate a cluster's token from its row, choosing whether the previous token stops working at once, with the command shown as it is after a connect (FR22).
- **FR33**: The install guide MUST say how to rotate a cluster's token and how to move a cluster from the service token to its own.

## Out of Scope

- Refusing the service token to cluster agents: a cluster with no token of its own, the floor's own cluster among them, keeps registering with it.

- Restarting a cluster agent from Lore: no path from Lore or the floor into a cluster exists, by design.
- Configuring a second floor: Lore records each cluster's floor and looks floors up by URL, but this feature configures only Lore's own.
- Choosing which cluster runs a visit: the floor's tag matching stays as it is. An agent definition is pinned to a cluster with the tag `cluster:<id>`.
