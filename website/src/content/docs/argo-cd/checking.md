---
title: Checking and troubleshooting a deploy
description: What to check before and after a deploy with Argo CD, a table of symptoms with their likely cause, rolling back in continuous mode, where each thing is defined, and where these pages take their facts from.
sidebar:
  order: 6
---

## Before deploying

Render what Argo CD will apply, from a checkout of the commit or tag in question:

```bash
helm template lore deploy/chart -f deploy/clusters/<cluster>.values.yaml
helm lint deploy/chart
```

## After deploying

In the Argo CD UI, open the `lore` application. Sync Status should be Synced and Health should be Healthy. The resource tree shows which object is still progressing or degraded, with its events and logs.

From a terminal with access to the cluster:

```bash
kubectl -n argocd get application lore
kubectl -n argocd get application lore -o jsonpath='{.status.sync.revision}{"\n"}'
kubectl -n lore-api rollout status deployment/lore-api
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

The second command prints the commit Argo CD deployed. The last prints the running image, which should match the tag in the values file at that commit.

In continuous mode the build workflow makes a check of its own: its `verify` job fails when the service does not report the new build within 20 minutes.

## When something is wrong

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Code merged, cluster still on the old image (continuous mode) | The build's `deploy(...)` pull request did not merge, or the push touched none of the workflow's paths | Check the workflow run and look for a `deploy-failed` issue. Re-run the workflow or dispatch it by hand. The hourly `deploy-catch-up.yml` also starts the build of a service left behind again. |
| Tag pushed, cluster unchanged (tag-only mode) | The tag is not the highest version matching the constraint, it is a pre-release, or it is not a semantic version | Compare the tag with the existing tags and with `targetRevision`. |
| Tag deployed, a service still runs its old image (tag-only mode) | The tag was placed before that service's `deploy(...)` pull request merged | Wait for the pull request to merge and release the next patch version. |
| Sync stuck in Progressing or Failed | A PreSync hook failed, usually a migration or the upgrade check | Read the hook Job's logs and fix the cause. The hooks are idempotent and the next sync re-runs them. |
| Sync wedged on an old attempt | Argo CD is still holding the failed operation | Terminate the sync in the UI and sync again, or clear it with `kubectl -n argocd patch application lore --type merge -p '{"operation":null}'`. |
| New pod in `CreateContainerConfigError` | An ExternalSecret cannot find its value | `kubectl -n <namespace> describe externalsecret <name>` names the missing key. |
| A change made on the cluster disappears | Self-heal reverted it | Make the change in git. |

## Rolling back in continuous mode

Revert the commit that bumped the image tag in the values file, or the chart change, and merge. Argo CD syncs the previous state.

- Reverting the code commit alone is not a rollback until its build has bumped the tag again.
- The Argo CD UI's History and Rollback can re-sync an earlier revision as a stopgap, but automated sync returns to whatever `main` says, so land the revert.
- Neither undoes a database migration.

For tag-only mode, see [Rolling back in tag-only mode](/lore/argo-cd/tags-only/#rolling-back-in-tag-only-mode).

## Where each thing is defined

### In Argo CD

| Object | What it defines |
| --- | --- |
| ApplicationSet `<cluster>-repos` | Which repositories are deployed, from which revision, and the sync policy. The tag-only change is made here. |
| AppProject `<project>` | What a generated Application may read and write. |
| Application `lore` | Generated from the ApplicationSet. Read it to see the resolved revision; do not edit it. |

### In the Lore repository

| File | What it defines |
| --- | --- |
| `deploy/chart/` | The umbrella chart Argo CD renders |
| `deploy/clusters/<cluster>.values.yaml` | The cluster's values, including every image tag |
| `.github/workflows/build-*.yml` and `_build-image.yml` | Building the images and starting the tag bump |
| `scripts/ci/bump-image-tag.sh` | The `deploy(...)` pull request that records a tag |
| `scripts/ci/verify-live-build.sh` | The wait for the cluster to report a new build |
| `.github/workflows/deploy-catch-up.yml` | The hourly restart of a build whose deploy was left behind |
| `deploy/chart/charts/ui-helm/migrations/` | The SQL migrations the PreSync hook applies |
| `deploy/chart/charts/lore-api-helm/templates/` | The upgrade check and the upgrade cleanup hooks |
| `.github/workflows/release.yml` | What a version tag starts besides the deployment |
| `deploy/install/` | The `lore-install` chart a release publishes |
| `deploy/README.md` | The repository's own deploy guide |

## Sources

The description of the repository is taken from its files as of 1 December 2026.

The Argo CD behaviour stated on these pages (tag and constraint resolution, the three-minute poll, the webhook endpoint, the generator's parameters, the order of precedence of values, and `$values` in a second source) is taken from the Argo CD documentation for its current stable release: Tracking and Deployment Strategies, the SCM Provider generator, and Git Webhook Configuration, with its pages on Helm and on multiple sources for the last two. Confirm it for the installed version with the check in [Verifying the change](/lore/argo-cd/tags-only/#verifying-the-change).
