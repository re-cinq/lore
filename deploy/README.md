# Deploying Lore

Lore runs on a GKE Autopilot cluster, deployed by Argo CD. Nothing in this
repository or its CI talks to the cluster: a release is a merge to `main`, and
the cluster pulls it.

This page names no project, cluster or web address. Where it writes
`<project>`, `<cluster>`, `<region>` or an `<... address>`, the team finds the
real value in the infrastructure repository.

## What Argo CD watches

Argo CD is installed by re-cinq/infrastructure (`docs/deploying.md` there). Its
ApplicationSet scans every repository of the re-cinq GitHub organisation and
deploys the ones that have both

- `deploy/chart/Chart.yaml`, the Helm chart, and
- `deploy/clusters/internal-cluster.values.yaml`, the values for this cluster.

The Argo application and its home namespace are named after the repository,
lowercased: `lore`. The chart's own templates stamp the namespaces its objects
land in (`lore-api`, `lore-ui`, `lore-db`, `lore-stations`, `lore-dgraph`,
`lore-floor`). Sync is automated with prune and self-heal: an object edited or
deleted by hand on the cluster is put back within minutes. A manual
`helm upgrade` against the cluster is wrong for the same reason, and Argo does
not run `helm install`, so `helm list` shows nothing there.

UI: `<argo cd address>` (Google sign-in, company accounts).

`deploy/chart/` is the umbrella chart: the service subcharts under
`chart/charts/` (lore-api, lore-mcp-gateway, lore-ui, lore-stations, lore-db
add-ons) plus the platform objects they need as templates: namespaces,
ExternalSecrets, ingresses, the `lore-db` CloudNativePG cluster with its
backups, Dgraph, and the monitoring objects. [`chart/README.md`](chart/README.md)
describes the chart itself.

One ingress shares a hostname: `lore-ui-live` sends `<ui host>/api/ws`
(the live socket, ADR-048) to lore-api, while every other path of that host stays
with the UI, so the session cookie rides the socket's upgrade.

## How a release happens

1. A pull request merges to `main`.
2. The build workflows (`.github/workflows/build-*.yml`) build the changed
   service images, push them to `ghcr.io` tagged with the short SHA, and
   commit the new tag into `deploy/clusters/internal-cluster.values.yaml`
   with `scripts/ci/bump-image-tag.sh` (one commit per image; the script
   rebases and retries when a sibling build got there first). The four
   service images are built under private names,
   `ghcr.io/re-cinq/lore-security-{api,mcp,ui,stations}`, because this
   repository holds work that is not released yet; the public
   `ghcr.io/re-cinq/lore-{api,mcp,ui,stations}` images get a build only when it
   is released (below). The agent image, which holds the tools an agent pod
   runs and none of this repository's source, keeps its public name
   `ghcr.io/re-cinq/lore-agent`.
3. Argo CD notices the new commit on `main` and syncs. Helm hooks
   (`pre-install,pre-upgrade`) run as Argo PreSync hooks first: the lore-db
   ownership reconciler (`lore-db-helm.ownershipReconciler.enabled`), then
   the ui migrate ConfigMap and Job (`lore-ui.migrations.enabled`), which
   applies `deploy/chart/charts/ui-helm/migrations/*.sql` not yet recorded in
   `lore.schema_migrations`. Both are on; they were switched off only for the
   first sync of the move to this cluster.
4. The build workflow's `verify` job waits (up to 20 minutes) until the
   service reports the new build, or a newer build of `main` that contains it
   (`scripts/ci/verify-live-build.sh`): lore-ui through its public
   `/api/version`, lore-api through its own `/api/version`, which it answers
   to the run's GitHub identity token (no stored token), stations and the MCP
   gateway through the start they last recorded on `GET /api/versions`, which
   needs a read token.
   Only then do the smoke tests run. After a lore-api build they also check
   the database behind lore-api: with `LORE_SMOKE_TOKEN` where the repository
   stores one, and with the run's GitHub identity token where it stores none.

A change that is not an image (an env var, a hostname, a resource request, a
new ExternalSecret) is an edit to the values file or the chart, merged like
any other PR. Argo deploys it the same way.

Render what Argo will apply before merging:

```sh
helm template lore deploy/chart -f deploy/clusters/internal-cluster.values.yaml
helm lint deploy/chart
```

## Releasing Lore

A release is a git tag `vX.Y.Z` on a commit of `main`. The tag gives every Lore
image that version, and publishes the install chart (`deploy/install`) with the
Lore, floor and Utopia charts inside, as `oci://ghcr.io/re-cinq/charts/lore-install`
at the version without the `v`. No image is rebuilt: the tag is added to the
images our own cluster runs, as recorded in
`deploy/clusters/internal-cluster.values.yaml`, and for a service image it is
added on the public image: the private build our cluster runs is copied to
`ghcr.io/re-cinq/<image>:vX.Y.Z` with the same digest. No commit carries the version:
`scripts/ci/package-install-chart.sh` stamps it into the image tags of the
staged copy of `deploy/install/values.yaml`, so the committed file and the
install guide name no release.

1. Wait until the `deploy(...)` pull requests of the build workflows for the
   commits you want have merged to `main`. Those values are what gets released.
2. Tag the commit and push the tag:
   `git tag vX.Y.Z <commit of main> && git push origin vX.Y.Z`.
3. `.github/workflows/release.yml` checks the tag. Before it publishes
   anything, its `compatibility` job packages the charts of the commit and
   checks that an upgrade changes no object (below). Then it runs
   `scripts/ci/release-images.sh`, verifies the digests, packages the install
   chart, checks that the archive pins every image to the version
   (`scripts/ci/check-install-pins.sh`), runs the upgrade check on that
   archive too, pushes it, and completes the GitHub
   release: it appends the chart address and the image table to the release of
   that tag if one exists, and creates the release otherwise. Utopia's chart
   comes from the git tag `v<utopia.image.tag>` of re-cinq/utopia, so that tag
   must exist, and the floor chart version in `deploy/install/Chart.yaml` must
   be published. Its `pack-tag` job also puts the same tag on
   re-cinq/lore-assembly-lines, the template of client packs
   (`scripts/ci/publish-pack.sh --tag`); main of that repository does not move.

The template is generated from Lore: `.github/workflows/pack-publish.yml` pushes
the export (`npm run pack:export -w apps/lore-api`) straight to its main on every
merge to `main`. Both jobs mint a GitHub App token from the secrets
`LORE_PACK_PUBLISH_APP_ID` and `LORE_PACK_PUBLISH_APP_PRIVATE_KEY`, an App with
contents write on that repository only. Set the repository variable
`LORE_PACK_PUBLISH_HOLD` to `true` to hold both, for an embargoed prompt or hook
fix; the next merge after unsetting it publishes everything held back.

An upgrade must not change what an install already has. Before the release
publishes anything, and on every pull request that touches the charts, the
three charts (`lore-install`, `lore-platform`, `lore-databases`) are rendered
twice with the same values, once from release 2.0.0 as published and once
from the tree, and every object is compared whole
(`scripts/ci/chart-compat/check.mjs`). The values are that release's own
install examples and the files under `scripts/ci/chart-compat/fixtures/`,
listed in `fixtures.yaml`. What the comparison leaves out is named at the top
of `contract.mjs`: an image's tag and digest, the labels that carry a chart
version, the release variable where it names its own image's tag, the values
of a Secret, and `status`. Any other difference fails the check unless
`accepted-changes.yaml` holds it, for the fixtures that show it, with the
reason an upgrade across it is safe; an entry there that a fixture no longer
shows fails too. An added object is written down whole (`--show '<identity>'`
prints it) and is held from then on like the rest. So a pull request that
changes an object says so in that file, and a reviewer reads it. The baseline
is fixed at 2.0.0, its archives pinned by digest in `baseline.json`; a later
release is not yet compared with the one before it, so moving the baseline
forward is a change to that file. The check renders without a
cluster; on a pull request it runs under Helm 4 and under 3.10, the oldest
the install guide supports (older ones cannot render the charts). What a
chart reads from the cluster while it installs (`lookup`) is not covered by
it yet. To run it:
`bash scripts/ci/package-install-chart.sh v0.0.0 /tmp/chart && node scripts/ci/chart-compat/check.mjs --candidate /tmp/chart`.

To check the packaging before tagging, run
`bash scripts/ci/package-install-chart.sh v0.0.0 /tmp/chart` and then
`bash scripts/ci/check-install-pins.sh v0.0.0 /tmp/chart/lore-install-0.0.0.tgz`
(the pull request check of the install chart does both). To see what a
release would tag, run
`bash scripts/ci/release-images.sh vX.Y.Z --dry-run` from the commit.

When it fails: a check that fails before any image is tagged (bad tag, commit
not on `main`) is fixed by deleting the tag
(`git push origin :refs/tags/vX.Y.Z`), fixing the cause and tagging again. A
version tag already on an image with another digest is an error on purpose, as
a version is never moved: pick the next version instead. A permission error
means a package does not give this repository the access the copy needs: read
on the private `lore-security-*` packages and write on the public `lore-*`
ones (package settings, "Manage Actions access"). If only the release step failed, run the workflow
again from the Actions tab, the image step is a no-op the second time.

## How to add a secret

Secret values live in Secret Manager in `<project>` and nowhere in git.

1. Declare the container in re-cinq/infrastructure,
   `projects/internal/secrets.tf`; merge and apply.
2. Add the value:
   `printf '%s' "$VALUE" | gcloud secrets versions add <name> --project=<project> --data-file=-`.
3. Map it under `platform.externalSecrets` in the values file (Kubernetes
   Secret name, namespace, and `keys` from Secret key to Secret Manager name),
   and reference it from the service's `secretKeyRef` in the same PR. The
   chart renders an `ExternalSecret` (`external-secrets.io/v1beta1`) that reads
   it through `ClusterSecretStore/gcp-secret-manager`.

A secret not yet copied from the old project can set its store to
`gcp-secret-manager-legacy`; that store goes away with the old project, so copy
the value instead of relying on it. Rotation, restart sets and the Gemini,
Utopia and lore-reviewer credentials:
[`docs/managing-secrets.md`](../docs/managing-secrets.md).

## How to check a rollout

In the Argo CD UI open the `lore` application: Sync Status should be Synced
and Health Healthy, and the resource tree shows which object is still
progressing or degraded, with its events and logs. From a terminal:

```sh
gcloud container clusters get-credentials <cluster> --region <region> --project <project>
kubectl -n argocd get application lore
kubectl -n lore-api rollout status deployment/lore-api
kubectl -n lore-ui rollout status deployment/lore-ui
kubectl -n lore-stations rollout status deployment/lore-stations
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}'
```

The last line prints the running image; it should match the tag in the values
file.

Metrics and dashboards are cluster-wide (Prometheus, Grafana and Headlamp are
installed by re-cinq/infrastructure). Lore declares what it wants scraped and
shown in `deploy/chart/templates/monitoring.yaml`: ServiceMonitors and the
dashboard ConfigMaps rendered from `deploy/chart/files/dashboards/*.json`,
toggled by `platform.monitoring.enabled`. Grafana is at `<grafana address>`
and Headlamp, a read-only view of the cluster, at `<headlamp address>`. Both
use Google sign-in.

## When a deploy does not arrive

A merged change has not shipped until the service runs it. Two things make a
deploy that does not arrive visible:

- When a build on `main`, its tag bump or the `verify` job fails, the
  workflow's `report-failure` job files or comments on one open
  `deploy-failed` issue per service ("Deploy failed: <service> is running an
  older image than main"), naming the requested tag, the running build and
  the run.
- The build workflows start on path filters, so after a failed build the next
  unrelated commits would never build that service again. The hourly
  `deploy-catch-up.yml` compares each service's tag in
  `deploy/clusters/internal-cluster.values.yaml` with the last commit on
  `main` that touches the service's build paths. A service left behind gets
  its build workflow dispatched on `main` and a comment on its `deploy-failed`
  issue. It tries once per change: when a dispatched build that already
  contained the change did not deploy, the issue is left to a person.
- A tag set by anything other than a `deploy(...)` bump, such as the rollback
  revert below, counts as a deliberate pin; the catch-up leaves it alone.

Close the issue once the service runs the intended build
(`GET /api/versions` shows it).

## How to roll back

Revert the commit that bumped the image tag in
`deploy/clusters/internal-cluster.values.yaml` (or the chart change) and
merge; Argo syncs the previous state. Reverting the code commit alone is not a
rollback until its build has bumped the tag again. The Argo UI's History and
rollback can re-sync an earlier revision as a stopgap, but automated sync
returns to whatever `main` says, so land the revert.

`helm rollback` does not apply: there is no Helm release on the cluster.

## When a sync is stuck

Most stuck syncs are a failed PreSync hook: the migrate Job or the ownership
reconciler exited non-zero, and Argo keeps the sync in Progressing or Failed
with the hook's Job in the tree.

1. Read the hook's logs in the Argo UI, or with
   `kubectl -n lore-ui logs job/<migrate job>` and
   `kubectl -n lore-db logs job/<reconciler job>`.
2. Fix the cause (usually a migration) in a PR. The hooks are idempotent and
   use `hook-delete-policy: before-hook-creation`, so the next sync re-runs
   them cleanly.
3. If Argo is wedged on the old attempt, Terminate the sync in the UI and
   Sync again, or
   `kubectl -n argocd patch application lore --type merge -p '{"operation":null}'`
   and let automated sync retry.

An ExternalSecret that cannot find its Secret Manager version leaves the new
pod in `CreateContainerConfigError` while the old pod keeps serving;
`kubectl -n <ns> describe externalsecret <name>` says which key is missing.

## What only our own cluster has

The install tutorials ([`docs/install`](../docs/install/README.md)) are for a cluster we do not run. What follows is ours.

The floor and the agent subsystem are separate Argo CD applications here, in the namespaces `floor` and `ai-agents`, installed as [floor/docs/install.md](https://github.com/re-cinq/floor/blob/main/docs/install.md) describes. The `deploy/install` chart is not used. The Secrets that chart writes from its values are mirrored here by External Secrets (`platform.externalSecrets` in the values file, rendered by `chart/templates/externalsecrets.yaml`). Their Secret Manager names:

| Secret Manager name | Kubernetes Secret |
| ------------------- | ----------------- |
| `lore-db-password` | `lore-api-db-password`, `lore-db-password` (lore-ui), `lore-stations-db-password` |
| `lore-agent-internal-token` | the Secret of the same name, in `lore-api` and `lore-stations` |
| `lore-station-token` | `lore-station-token` (lore-stations), `lore-api-station-token` (lore-api) |
| `lore-gateway-token` | the Secret of the same name, in `lore-api`: the MCP gateway presents it for its own two calls and lore-api recognises it |
| `lore-github-app-*` | `github-app-credentials`, `lore-stations-github-app` |
| `lore-webhook-secret`, `lore-github-oauth-*` | `lore-webhook-secret`, `lore-github-oauth` |
| `lore-anthropic-api-key`, `lore-gemini-api-key` | `lore-anthropic-key`, `lore-stations-anthropic-key`, and the Gemini key |
| `lore-floor-service-token`, `lore-floor-git-credential-token` | `floor-service-token`, `floor-git-credential-token` |
| `lore-slack-*` | `lore-slack-credentials`, `lore-stations-slack` |
| `lore-ghcr-pull-secret` | `ghcr-pull-secret` for the images that are not public on this cluster |

Disaster recovery: the cluster's add-ons and cloud resources come back from re-cinq/infrastructure and Argo CD syncs the chart again. The Secret Manager containers keep their versions, so a rebuilt platform attaches to them with no re-seeding. Everything else is in the two Postgres databases and Dgraph, so back those up.

lore-api's Cloud Trace exporter has no `roles/cloudtrace.agent` grant here, so traces are off ([#3905](https://github.com/re-cinq/lore/issues/3905)).

## What is not here

Google Cloud resources (service accounts, buckets, Secret Manager containers,
the BigQuery billing export) and the cluster baseline the chart assumes
(External Secrets Operator and its ClusterSecretStores, the CloudNativePG
operator, cert-manager, ingress, Prometheus, Grafana, Headlamp, Argo CD) are in
re-cinq/infrastructure (`projects/internal`). This repository carries no
Terraform since #4197: lore is a Helm chart only.
