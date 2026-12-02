# Install Lore with Flux

You will have Flux install and upgrade the two Lore charts from `HelmRelease` objects, instead of running `helm upgrade --install` yourself. This page replaces the two steps of your cluster's page that install the databases and Lore ([AKS](aks.md), [GKE](gke.md) or [kind](local.md)), and its Upgrade and Remove sections. The step numbers below are this page's own. Everything else on that page stays as written: the operators, the values file, the agents' model key and the checks.

A `HelmRelease` works because Flux's helm-controller runs a real Helm install against the cluster. The charts generate tokens and database passwords once and read them back from the cluster on every upgrade, and that read works here as it does with the `helm` command. It does not work when Flux applies manifests you rendered beforehand (a `Kustomization` over `helm template` output): each render then generates new tokens. Use a `HelmRelease`.

## Before you start

| You need | Why |
| -------- | --- |
| Everything under "Before you start" on your cluster's page | the cluster, DNS, GitHub and the model endpoint are the same |
| Flux 2.3 or newer on the cluster, with source-controller and helm-controller | the manifests use `helm.toolkit.fluxcd.io/v2` |
| The `flux` command, optional | to start a reconcile without waiting for the interval |
| helm-controller allowed to read Secrets and Namespaces in the whole cluster | the charts look up what an earlier install left. The default install of Flux (cluster-admin) is enough. If a `HelmRelease` names a `serviceAccountName` of yours, that account needs it too |

Install the operators as your cluster's page says first (CloudNativePG, the ingress controller, cert-manager), with its commands or with `HelmRelease` objects of your own.

The manifests below live in `flux-system`. Apply them with `kubectl apply -f`, or commit them to the repository Flux reads. They hold no secrets.

## 1. Add the chart source

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: HelmRepository
metadata:
  name: lore
  namespace: flux-system
spec:
  type: oci
  interval: 1h
  url: oci://ghcr.io/re-cinq/charts
```

The charts are public, so the source needs no credentials.

## 2. Install the databases

This replaces "Install the databases" on your cluster's page. With a database of your own, skip it and follow the alternative on that page.

```yaml
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: lore-databases
  namespace: flux-system
  annotations:
    kustomize.toolkit.fluxcd.io/prune: disabled
spec:
  interval: 1h
  releaseName: lore-databases
  targetNamespace: lore-db
  storageNamespace: lore-db
  install:
    createNamespace: true
  chart:
    spec:
      chart: lore-databases
      sourceRef:
        kind: HelmRepository
        name: lore
  # values:
  #   defaults:
  #     storageClass: <class>
```

```bash
kubectl -n flux-system wait --for=condition=Ready helmrelease/lore-databases --timeout=10m
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

Both waits print `condition met`. The chart also creates `lore-floor` and the other namespaces Lore runs in.

The `prune: disabled` annotation matters. Deleting this `HelmRelease` uninstalls the release, which deletes both database clusters. Without the annotation, removing the file from git, or a mistake in the `Kustomization` that holds it, would do that.

## 3. Store your values

Fill in the values file as your cluster's page says, including its offline check with `helm template`. The file holds secrets, so it goes into the cluster as a Secret and not into git:

```bash
kubectl -n flux-system create secret generic lore-values \
  --from-file=values.yaml=my-values.yaml
```

To keep the file in git instead, encrypt it with SOPS or Sealed Secrets, as the Flux documentation describes, so that the same Secret appears in the cluster.

## 4. Install Lore

This replaces "Install Lore" on your cluster's page.

```yaml
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: lore
  namespace: flux-system
  annotations:
    kustomize.toolkit.fluxcd.io/prune: disabled
spec:
  interval: 1h
  timeout: 15m
  releaseName: lore
  targetNamespace: lore-floor
  storageNamespace: lore-floor
  dependsOn:
    - name: lore-databases
  chart:
    spec:
      chart: lore-install
      sourceRef:
        kind: HelmRepository
        name: lore
  valuesFrom:
    - kind: Secret
      name: lore-values
```

```bash
kubectl -n flux-system wait --for=condition=Ready helmrelease/lore --timeout=20m
```

It prints `condition met`. Tokens you left empty are generated and kept.

Three settings are not yours to change:

- `releaseName: lore` and `targetNamespace: lore-floor`. The chart stops the install for any other name or namespace. Without `releaseName`, Flux would name the release `lore-floor-lore`.
- No `install.createNamespace` on this release. `lore-databases` already created `lore-floor`, and Flux 2.8 and newer install with Helm 4, whose namespace creation can remove the database release's metadata from an existing `lore-floor` ([namespace safety on upgrade](../../deploy/install/README.md#namespace-safety-on-upgrade)). With a database of your own, create `lore-floor` yourself first and remove `dependsOn`.
- `storageNamespace` equal to `targetNamespace`. Helm's record of the release then sits where `helm list -n lore-floor` finds it, as after an install by hand.

Leave `driftDetection` off, which is the default. The next step fills `agent-secrets` by hand, and drift correction may empty it again.

Then continue on your cluster's page with "Give the agents their model key" and "Verify the install".

## Versions

The manifests name no version, so each release installs the latest chart. Flux then also upgrades by itself: within an hour of a new Lore release it upgrades both charts. To decide yourself when to upgrade, pin both charts to the same version:

```yaml
  chart:
    spec:
      chart: lore-install
      version: "X.Y.Z"
```

A release `vX.Y.Z` is chart version `X.Y.Z`. Some upgrades have steps to run by hand before or after ([Upgrades](upgrades.md)), which is a reason to pin.

## Move an existing Helm install under Flux

Apply the same manifests to a cluster where you installed with `helm upgrade --install`. Flux finds the releases `lore-databases` in `lore-db` and `lore` in `lore-floor` and upgrades them in place; it creates nothing a second time. Create the `lore-values` Secret from the values file you installed with first, and pin the version you run, so that the first reconcile changes nothing.

## Upgrade

With a pinned version, change `version` in both `HelmRelease` objects. After you change the values Secret or a manifest, Flux picks it up at the next interval, or at once with:

```bash
flux reconcile helmrelease lore -n flux-system
```

Compare the new chart's example values file with yours first. An upgrade keeps every Secret and both databases. Generated tokens are read back, and a Secret you made yourself is never touched.

## Remove

Deleting a `HelmRelease` uninstalls its release, with the same result as `helm uninstall` on your cluster's page.

```bash
kubectl -n flux-system delete helmrelease lore
kubectl -n flux-system delete helmrelease lore-databases
```

The first deletes the `lore-dgraph` namespace and the Dgraph volume. The second deletes the two database clusters, so check `kubectl -n lore-db get pvc`. The namespaces and the password Secrets stay. Remove the files from git as well, or Flux applies them again.

## If it fails

`kubectl -n flux-system describe helmrelease lore` shows the chart's message. The table on your cluster's page explains each one. These are particular to Flux:

| Message | Cause and fix |
| ------- | ------------- |
| `the release must be named lore and live in lore-floor` | `releaseName` or `targetNamespace` differs from step 4 of this page. |
| `namespaces "lore-floor" not found` | The databases release has not created it. Wait for `lore-databases`, or create the namespace yourself when you bring your own databases. |
| `Secret lore-floor/floor-postgres does not exist` | The same: `lore-databases` is not installed, or its `HelmRelease` is not Ready. |
| `secrets is forbidden` or `namespaces is forbidden` while rendering | The service account helm-controller uses may not read Secrets or Namespaces. See "Before you start". |
| `still holds the placeholder CHANGE-ME` | The `lore-values` Secret holds an unfinished values file. Fix the file, create the Secret again, then reconcile. |
| The release stays failed after you fixed the cause | Flux does not retry a failed install by itself unless you set `install.remediation.retries`. Run `flux reconcile helmrelease lore -n flux-system --force`. |
