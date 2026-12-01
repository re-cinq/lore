---
title: Deploying tags only
description: Make Argo CD deploy the commit a version tag points at and ignore main. The one field that changes, three variants, how a constraint is resolved, what to do before switching, releasing, verifying and rolling back.
sidebar:
  order: 2
---

In tag-only mode Argo CD deploys the commit a version tag points at, and ignores `main`. The Lore repository already makes such tags: a release is a git tag `vMAJOR.MINOR.PATCH` on a commit of `main`.

1. A pull request merges to `main`.
2. The build workflows build the images and record their tags in the values file on `main`.
3. A release tag `vX.Y.Z` is pushed on a commit of `main`.
4. Argo CD finds the tag and renders the chart and the values file at the tagged commit.
5. The PreSync hooks run.
6. The workloads roll out.

Steps 1 and 2 repeat for every merge without touching the cluster. Step 3 is the only event Argo CD acts on.

## What changes and what does not

| | Continuous mode | Tag-only mode |
| --- | --- | --- |
| `spec.source.targetRevision` | The default branch | A version constraint over tags, or one exact tag |
| What triggers a deploy | Any commit on `main` | A new version tag |
| What is deployed | The chart and values at the head of `main` | The chart and values at the tagged commit |
| Build workflows and tag bumps | Run on every merge | Unchanged: they still run on every merge, and their result waits on `main` |
| Sync policy, hooks, secrets | As described in [How Argo CD deploys Lore](/lore/argo-cd/how-it-works/) | Unchanged |

The values file at the tagged commit names each image by the short SHA its build recorded. Those images were pushed when the builds ran, so a tag deploys without waiting for any workflow.

## The change in Argo CD

Choose one of the three variants. In all of them the only field that changes is `targetRevision`.

**Variant A: every application the ApplicationSet generates deploys tags only.** In the ApplicationSet template, replace

```yaml
targetRevision: '{{ .branch }}'
```

with

```yaml
targetRevision: '*'
```

**Variant B: only Lore deploys tags; other repositories keep tracking their default branch.** Replace the same line with

```yaml
targetRevision: '{{ get (dict "<lore-repo>" "*") .repository | default .branch }}'
```

The expression looks the repository up in a map of repository name to revision, and falls back to the default branch for a repository that is not in the map. Add further repositories as more pairs: `dict "<lore-repo>" "*" "<other-repo>" "1.*"`.

**Variant C: pin one exact tag and move it by hand.** Use the fully qualified tag reference in place of the constraint, in either variant above:

```yaml
targetRevision: refs/tags/v1.3.0
```

Nothing is deployed until this line is changed to the next tag. This is the variant to use when each deployment needs an explicit decision, or when the installed Argo CD does not resolve version constraints for Git (see [Verifying the change](#verifying-the-change)).

No other Argo CD object changes. The AppProject, the repository credentials and the sync policy stay as they are. The ApplicationSet's `pathsExist` filter is still evaluated on the default branch, so the chart and the values file must exist there as well as in the tagged commit.

## How the constraint is resolved

A constraint is matched against tags only, never branches. Argo CD treats a `targetRevision` that contains `*`, `>`, `<`, `~`, `^` or a range as a semantic-version constraint, lists the repository's tags, and deploys the highest version that matches.

- **Highest version wins, not the newest tag.** If `v1.4.0` exists and `v1.3.1` is pushed afterwards, `v1.4.0` stays deployed.
- **`*` matches stable versions only.** A pre-release such as `v1.4.0-rc.1` is ignored. To include pre-releases, use `*-0`.
- **A narrower constraint holds a cluster on one line.** `1.*` follows minor and patch releases of version 1 and never moves to `2.0.0`; `1.3.*` follows only patches of 1.3.
- **Tags that are not semantic versions are ignored.**
- **Quote the value.** In YAML an unquoted `*` is an alias marker, so write `'*'`.

## Before switching

1. **Tag what is running.** On the first sync after the change, Argo CD deploys the highest existing tag. If that tag is older than `main`, the cluster is moved back to it, while the database keeps the migrations the newer code applied. Push a release tag on the current head of `main`, after its `deploy(...)` pull requests have merged, so the highest tag equals what is running.
2. **Protect the tags.** From now on, whoever can push a tag `v*` deploys to the cluster. Argo CD does not check that a tag is on `main`: the release workflow checks it, but Argo CD acts on the tag independently. Add a tag ruleset on the Git host that restricts who may create `v*` tags and forbids updating and deleting them.
3. **Treat a tag as immutable.** Moving a tag to another commit redeploys the cluster to that commit.
4. **Move the `verify` and `smoke` jobs.** See [What else changes](#what-else-changes): left as they are, they fail on every merge.

## Releasing in tag-only mode

1. Merge the changes to `main`.
2. Wait until the `deploy(...)` pull requests of the build workflows for those commits have merged. A tag placed before they merge deploys the previous images of those services, because the values file at that commit still names them.
3. Tag the commit and push the tag: `git tag vX.Y.Z <commit of main> && git push origin vX.Y.Z`.
4. Argo CD finds the tag at its next poll and syncs. The release workflow runs in parallel and does not gate the deployment.

## What else changes

- **The `verify` job no longer sees its build arrive.** It runs after each tag bump on `main` and waits, up to 20 minutes, for the cluster to report that build. In tag-only mode the cluster has not changed, so the job fails, `report-failure` files a `deploy-failed` issue, and `smoke` does not run. Move `verify` and `smoke` to run on a tag push if they should check each deployment, or remove them from the build workflows.
- **A fix reaches the cluster only through a new tag.** That includes configuration changes and a revert.
- **`main` and the cluster differ between releases.** Compare the running image with the values file at the deployed tag, not at the head of `main`.

## Verifying the change

After applying the change, check which revision Argo CD resolved:

```bash
kubectl -n argocd get application lore \
  -o jsonpath='{.spec.source.targetRevision}{"\n"}{.status.sync.revision}{"\n"}'
git rev-parse 'vX.Y.Z^{commit}'
```

The first line printed is the constraint or tag, the second is the commit Argo CD deployed. It must equal the commit the last command prints for the highest release tag. If the Application reports that it cannot resolve the revision, the installed Argo CD does not support version constraints for Git sources: use Variant C, and confirm against the Tracking and Deployment Strategies page of the Argo CD documentation for the installed version.

## Rolling back in tag-only mode

A constraint always returns to the highest matching version, so there are two ways back:

- **Release a higher version that reverts the change.** Revert on `main`, wait for the tag bumps, and tag the next patch version. This is the normal path, and it keeps versions immutable.
- **Pin the previous tag.** Set `targetRevision` to `refs/tags/<previous tag>` (Variant C) until a fixed version exists, then restore the constraint. Make the change in the ApplicationSet: an edit to the generated Application is overwritten.

Neither path undoes a database migration.

Going back to a release older than 2.0.0 needs one more step first, the rollback cleanup. [How Argo CD deploys Lore](/lore/argo-cd/how-it-works/#hooks-on-every-sync) names the setting.
