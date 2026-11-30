# lore-platform — the platform umbrella chart

One Helm chart for the whole Lore platform. It vendors the five service charts
as subcharts under `charts/`:

| Subchart (value key) | Namespace    | Workload |
|----------------------|--------------|----------|
| `lore-api`           | `lore-api`   | Lore REST API server |
| `lore-ui`            | `lore-ui`    | Next.js web UI (+ DB migrate hook) |
| `lore-db-helm`       | `lore-db`    | CNPG ownership-reconciler hook |
| `lore-mcp-gateway`   | `lore-api`   | lore-mcp HTTP gateway for agent pods |
| `lore-stations`      | `lore-stations` | stations service (sweeps, event drain, floor stations) |

## One release, many namespaces

Argo CD renders this chart as one release named `lore` in the application's
home namespace `lore`, but its resources land in four namespaces. Each subchart
template sets `metadata.namespace: {{ .Values.namespace }}` explicitly (instead
of relying on `.Release.Namespace`) and pins resource names to `.Chart.Name`
(instead of `.Release.Name`). Without that, every resource would inherit the
parent release name/namespace and collide. The per-subchart `namespace` default
lives in each subchart's `values.yaml`; the parent `values.yaml` restates them.

Subcharts are **vendored** (physically under `charts/`), so no
`helm dependency build`/`update` step is needed — `helm template`/`install`
work as-is.

## Deploy contract: the values file owns config, CI owns image tags

- **Argo CD** on re:cinq's internal cluster (re-cinq/infrastructure,
  docs/deploying.md; [../README.md](../README.md)) installs this chart with
  `deploy/clusters/internal-cluster.values.yaml`: every env, secret name and
  hostname lives there and changes by PR.
- **CI** (`.github/workflows/build-{lore-api,mcp-server,stations,ui}.yml`)
  records each freshly built image's short SHA in that same values file
  through `scripts/ci/bump-image-tag.sh` and pushes the commit to `main`;
  Argo CD rolls it out. Several builds from one push each land their own
  commit; the script rebases and retries when a sibling got there first.

Not deployed by this chart: the cluster and its baseline (an ingress controller,
cert-manager when `platform.clusterIssuer` is set, External Secrets when
`platform.externalSecrets` is used, CloudNativePG when `platform.database` is
used), which the cluster's owner provides; re-cinq/infrastructure does for our
own. The namespaces, ingresses, NetworkPolicies and the Dgraph StatefulSet ship
here, and the ExternalSecrets and CNPG cluster when asked for.

Settings that default to today's behaviour so an existing cluster renders the
same, and are switched on by `deploy/install/values.yaml`: `hardened` on each
app subchart (non-root user, read-only root, dropped capabilities, seccomp),
`platform.networkPolicies.enabled` and `platform.podSecurity`.
`global.nodeSelector` and `global.tolerations` place every workload; each
subchart's own values win.

`global.github.org` is the install's main GitHub organization and
`global.github.orgs` the optional list of every organization it serves. The
chart renders them as `GITHUB_ORG` and `GITHUB_ORGS` (comma-joined) into the
workloads that read them: the lore-api Deployment, its two pre-upgrade Jobs and
the stations Deployment. No subchart sees another's `env`, so set the
organizations here and nowhere else. Where a subchart's own `env` also names
`GITHUB_ORG` or `GITHUB_ORGS`, the two must agree; the chart refuses to render
when they differ (logins compared without letter case, lists without order).
When they agree, every workload gets the value as `global.github` writes it,
letter case kept. Once `global.github` is used, the organizations are set there
only: a subchart's own `env` entry is never rendered then, and one that names a
list while `global.github.orgs` is unset stops the render. A subchart's own
`env` entries are rendered only while `global.github` sets neither value. The render stops when the list is set and
does not contain the main organization, compared without regard to letter case.

The shared admin token is the exception: no subchart names its Secret by
default. `lore-api.ingestTokenSecret.name` and
`lore-mcp-gateway.ingestTokenSecret.name` are empty, and the
stations present their own token (`lore-stations.stationTokenSecret`). A cluster
whose callers still present the shared token names `lore-ingest-token` in its
values, as `deploy/clusters/internal-cluster.values.yaml` does; removing those
names is the withdrawal (`docs/install/README.md`).

The MCP gateway's own calls to lore-api, its read of the skill catalogue and its
version report, carry a token of their own: `lore-mcp-gateway.gatewayTokenSecret`
and `lore-api.gatewayTokenSecret` name the one Secret both read. Both are empty
by default; without them those two calls carry the shared token where a cluster
still names it, and no credential otherwise.

## Hook ordering

Pre-install/pre-upgrade hooks run as Argo CD PreSync hooks on **every** sync
(they are release-scoped). Weights order them: lore-db ownership-reconciler (`-10`) →
ui migrate ConfigMap (`-5`) → ui migrate Job (`0`). All hooks are idempotent,
so they no-op when re-run by an unrelated (e.g. floor) deploy.

## Render locally

```
helm template lore . --include-crds --namespace lore -f ../clusters/internal-cluster.values.yaml
helm lint .
```
