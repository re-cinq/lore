---
title: Applying your own values file
description: Three places a values file of your own can live with Argo CD. The cluster values file, a second repository layered over it, or the published lore-install chart, each with its manifest and what to know about it.
sidebar:
  order: 3
---

There are three places a values file of your own can live. Which one fits depends on whether you deploy from a copy of the Lore repository or from the published chart.

| Where the values live | Deployed from | A values change is deployed |
| --- | --- | --- |
| 1. In the Lore repository, as the cluster values file | The repository | With the next commit (continuous mode) or the next tag (tag-only mode) |
| 2. In a repository of your own, layered over the cluster values file | The Lore repository plus yours | When your repository changes, independently of Lore's tags |
| 3. In a repository of your own, with the published `lore-install` chart | The chart registry plus your repository | When your repository changes, or when a new chart version matches |

Helm merges value files in the order listed, and the last file wins. The order of precedence in Argo CD is `parameters`, then `valuesObject`, then `values`, then `valueFiles`, then the chart's own `values.yaml`.

## Option 1: the cluster values file

`deploy/clusters/<cluster>.values.yaml` is already a values file of your own: it is the one the Application applies, and nothing else in the repository reads it except the build workflows, which write the image tags into it. Put your settings there. No Argo CD change is needed.

In tag-only mode the file is read at the tagged commit, so a change to it reaches the cluster only with the next tag.

## Option 2: a second repository for your values

Use this when your settings must not live in the Lore repository, or must be deployable without a Lore release. The Application gets two sources: the chart, and your repository as a source of value files only.

A shared ApplicationSet template is a poor place for this, because the second source applies to one application only. Define the Lore Application on its own, and exclude the Lore repository from the ApplicationSet so the two do not manage the same objects.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: lore
  namespace: argocd
spec:
  project: <project>
  sources:
    - repoURL: https://github.com/<org>/<lore-repo>.git
      targetRevision: '*'
      path: deploy/chart
      helm:
        releaseName: lore
        valueFiles:
          - ../clusters/<cluster>.values.yaml
          - $values/<path>/lore.values.yaml
    - repoURL: https://github.com/<org>/<config-repo>.git
      targetRevision: main
      ref: values
  destination:
    server: https://kubernetes.default.svc
    namespace: lore
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
      - ServerSideApply=true
```

To exclude the repository from the ApplicationSet, add a selector to its generator entry, at the same level as `scmProvider`:

```yaml
- scmProvider:
    # as before
  selector:
    matchExpressions:
      - key: repository
        operator: NotIn
        values: ["<lore-repo>"]
```

What to know about this layout:

- **Keep the cluster values file first in the list.** It carries the image tags the build workflows record. Your file comes after it and overrides only what it sets.
- **Do not set image tags in your file.** A tag there overrides the one the release recorded, and the cluster no longer runs what the tag describes.
- **`$values` resolves to the root of the source that has `ref: values`.** The path after it is relative to that root. `$values` may only appear at the start of a path.
- **The source with `ref` and no `path` produces no manifests.** It only supplies files.
- **Each source has its own `targetRevision`.** As written, the chart follows version tags and your values follow `main` of your repository, so a values change is deployed without a Lore tag. To gate values on tags as well, give that source a tag or a constraint too.
- **The AppProject must allow both repositories** in `sourceRepos`, and Argo CD needs credentials for both.
- **The AppProject must allow the floor's admission policy.** The floor chart installs a `ValidatingAdmissionPolicy` and a `ValidatingAdmissionPolicyBinding` (group `admissionregistration.k8s.io`), which a project that lists its cluster-scoped kinds refuses with "not permitted in project". Add both to `clusterResourceWhitelist`, by name where your Argo CD takes one, or set `clusterAgent.manageRepositorySecrets: false` for the floor. See [Pass secrets to agents](/lore/run/agent-secrets/).
- **Deleting an Application the ApplicationSet generated removes its resources** unless the ApplicationSet preserves them. When moving an existing installation to a standalone Application, set `spec.syncPolicy.preserveResourcesOnDeletion: true` on the ApplicationSet first, then add the selector, then create the Application above.

Check what was resolved for each source:

```bash
kubectl -n argocd get application lore -o jsonpath='{.status.sync.revisions}{"\n"}'
```

It prints one commit per source, in the order of `sources`.

## Option 3: the published install chart

Read [The published chart with Argo CD](/lore/argo-cd/published-chart/) before the first sync. It names what the chart does differently when Argo CD only renders it.

Use this when you do not hold a copy of the Lore repository. Every release publishes the `lore-install` chart to `oci://ghcr.io/re-cinq/charts` at the release's version without the `v`, and that chart names every Lore image at the same version. Tracking chart versions is therefore tag-only deployment by construction, and your values file never carries an image tag.

```yaml
  sources:
    - repoURL: ghcr.io/re-cinq/charts
      chart: lore-install
      targetRevision: '*'
      helm:
        releaseName: lore
        valueFiles:
          - $values/<path>/my-values.yaml
    - repoURL: https://github.com/<org>/<config-repo>.git
      targetRevision: main
      ref: values
  destination:
    server: https://kubernetes.default.svc
    namespace: lore-floor
```

The parts not shown (`apiVersion`, `kind`, `metadata`, `project` and `syncPolicy`) are as in Option 2. The destination namespace differs: it is `lore-floor`. Points specific to this chart:

- **The registry address has no `oci://` prefix in `repoURL`.**
- **`targetRevision` is a chart version or a constraint over chart versions:** `1.3.0` pins one, `1.*` follows version 1, `'*'` follows every stable version.
- **Start your values from the chart's example file for your platform** (`values.gke.example.yaml`, `values.aks.example.yaml`, `values.local.example.yaml`, or `values.minimal.example.yaml` for the smallest install), as the [install guide](/lore/install/) describes.
- **Do not let the chart generate its secrets.** Installed with `helm upgrade --install`, the chart generates tokens and database passwords once and reads them back from the cluster on every upgrade. Argo CD only renders the chart and cannot read the cluster, so it would generate new ones on each sync. Create the Secrets yourself and set `secrets.create: false`, or set every value under `secrets:` explicitly. The first keeps secret values out of git.
- **Bring your own database.** For the same reason, the install guide says to use a database of your own with a rendering tool, not the `lore-databases` chart.
- **Create the namespaces yourself and set `namespaces: []`.** The chart marks the namespaces it creates as Helm hooks. [The published chart with Argo CD](/lore/argo-cd/published-chart/#the-charts-namespaces-are-helm-hooks) says why that matters.
- **This chart bundles three charts:** `lore-platform` (the chart in `deploy/chart`), the floor with the agent subsystem, and optionally Utopia. Its values are nested differently from `deploy/chart`: Lore's settings sit under `lore-platform`, the floor's under `floor`.
- **The install guide uses the namespace `lore-floor` and the release name `lore`.** Read its notes on that namespace in [Namespaces and Secrets](/lore/install/chart-values/#namespace-safety-on-upgrade) before the first sync.
