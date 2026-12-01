---
title: The published chart with Argo CD
description: What the lore-install chart does differently when Argo CD only renders it, the two values to set, the steps of a first install, an example Application, upgrading, rolling back, and what is still untested.
sidebar:
  order: 4
---

:::caution[Not yet run end to end]
A rehearsal of this page is planned. Until it has run, what this page says comes from how the chart is built and from rendering it with `helm template`. The install that has been rehearsed is the one with Helm: [pick your case](/lore/install/).
:::

This page goes with Option 3 of [Applying your own values file](/lore/argo-cd/your-values/#option-3-the-published-install-chart). Argo CD does not run `helm install` or `helm upgrade`. It renders the chart and applies the result. The `lore-install` chart was written for Helm, so some things behave differently. This page names each one and what to set for it.

## What is different

### The chart cannot read the cluster

With Helm, the chart generates its tokens once and reads them back from the cluster on every upgrade. A render has no cluster to read. Rendered twice with the values of its minimal example, the chart writes twelve Secrets with new tokens each time.

So the tokens must come from you. There are two ways, and the [table of Secrets](/lore/install/chart-values/#secrets-your-values-or-your-own-secret) lists every Secret with its namespace and keys.

- **Create the Secrets yourself and set `secrets.create: false`.** The chart then writes no Secret of its own. This is the way this page uses.
- **Set every token under `secrets:` in your values.** With all of them set, two renders are the same. The tokens are `internalToken`, `stationToken`, `gatewayToken`, `webhookSecret`, `userTokenEncryptionKey`, the four under `floor`, and `githubApp.webhookSecret`. Each must be at least 32 characters; `openssl rand -hex 32` makes one. The chart still writes these Secrets as Helm hooks, and how Argo CD treats a Secret that is a hook has not been tested here.

One Secret is rendered either way: `agent-secrets` in `lore-floor`, which the floor creates empty and you fill with the model key. The floor's chart creates it only when it cannot see it, and a render never sees it, so every render carries it empty. Whether a sync leaves the keys you added in place has not been tested. Check it after your first sync, before agents run.

### Bring your own databases

The `lore-databases` chart generates its passwords the same way, so do not deploy it through Argo CD. Use two PostgreSQL 16 databases of your own, as the Cloud SQL and Azure alternatives of the [GKE](/lore/install/gke/#2-install-the-databases) and [AKS](/lore/install/aks/) pages describe, and create the four database Secrets of the table yourself.

### The chart's namespaces are Helm hooks

The chart creates `lore-api`, `lore-ui` and `lore-stations` only when it cannot see them, and marks them as hooks that run before an install. A render never sees them, so it writes them every time. How Argo CD treats a namespace that is a hook has not been tested, and a namespace that is deleted takes everything in it along.

Create the namespaces yourself and set `namespaces: []`. The chart then renders none of the three. Create `lore-floor` yourself as well: it is the namespace the Application deploys into. `lore-dgraph` is still rendered, as a plain object.

### Jobs run on every sync

Helm runs a hook on an install or on an upgrade. Argo CD has only syncs, and runs the hooks marked for either on each one. With the two settings above, the chart still has five such Jobs.

| Job | Namespace | On a repeated run |
| --- | --- | --- |
| `lore-ui-migrate` | `lore-ui` | applies the database migrations that are not applied yet, and skips the rest |
| `lore-floor-migrate` | `lore-floor` | migrates the floor's database |
| `lore-api-upgrade-check` | `lore-api` | asks GitHub about the App's installation and its permissions, so GitHub must be reachable on every sync. When it fails, the sync stops |
| `lore-api-upgrade-cleanup` | `lore-api` | scales `lore-api` to zero and ends old sessions once, records that it ran, and does nothing on later runs |
| `lore-dgraph-schema-apply` | `lore-dgraph` | applies the graph schema again, after the sync |

Two of them were written to run before an upgrade only: the check and the cleanup. On a first sync they run before `lore-api` exists. That first sync has not been tested.

### Parts written for upgrades

The `lore-install` chart has no template that renders on an upgrade only. The `lore-databases` chart has one, the stop that protects `lore-floor`, and it never renders under Argo CD. This is one more reason to keep that chart out of Argo CD.

Helm keeps an object marked `helm.sh/resource-policy: keep` when a newer chart no longer renders it. Do not count on that under Argo CD. Leave automatic pruning off, and read what a sync would remove before you sync a new release.

## Install

1. Install the operators of your cluster's page: an ingress controller, and cert-manager if you use it. CloudNativePG is not needed with your own databases.
2. Create the GitHub App: [GitHub App setup](/lore/install/github-app/).
3. Create the namespaces `lore-floor`, `lore-api`, `lore-ui` and `lore-stations`.
4. Create every required Secret of the [table](/lore/install/chart-values/#secrets-your-values-or-your-own-secret), and the optional ones you use. Tokens that the table says must be equal in two Secrets must be equal.
5. Write your values as on your cluster's page, and add the two settings from above.
6. Create the Application and sync it.
7. Give the agents their model key, as step 5 of your cluster's page says.

### An example Application

This one keeps its values inline. To keep them in a repository of your own, use the two sources of [Option 3](/lore/argo-cd/your-values/#option-3-the-published-install-chart).

Pin `targetRevision` to one release, or give it a constraint over chart versions. The releases page of the Lore repository lists the releases, and a release `vX.Y.Z` is chart version `X.Y.Z`.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: lore
  namespace: argocd
spec:
  project: <project>
  destination:
    server: https://kubernetes.default.svc
    namespace: lore-floor
  source:
    repoURL: ghcr.io/re-cinq/charts
    chart: lore-install
    targetRevision: "<version>"
    helm:
      releaseName: lore
      valuesObject:
        namespaces: []
        secrets:
          create: false
        global:
          github:
            org: "<your organization>"
        lore-platform:
          platform:
            ingressClassName: traefik
            clusterIssuer: letsencrypt-prod
            ingresses:
              - { name: lore-api, namespace: lore-api, host: lore-api.example.com, service: lore-api, port: 3000 }
              - { name: lore-mcp, namespace: lore-api, host: lore-mcp.example.com, service: lore-mcp-gateway, port: 8080 }
              - { name: lore-ui, namespace: lore-ui, host: lore.example.com, service: lore-ui, port: 3000 }
              - { name: lore-ui-live, namespace: lore-api, host: lore.example.com, path: /api/ws, pathType: Prefix, service: lore-api, port: 3000 }
          lore-api:
            env:
              LORE_WEBHOOK_URL: https://lore-api.example.com/api/webhook/github
              LORE_API_URL: https://lore-api.example.com
              LORE_UI_URL: https://lore.example.com
          lore-ui:
            env:
              GITHUB_APP_SLUG: "<your App's slug>"
              LORE_API_PUBLIC_URL: https://lore-api.example.com
              LORE_WS_URL: wss://lore.example.com/api/ws
          lore-stations:
            ingestUrl: https://lore-api.example.com
            env:
              LORE_UI_URL: https://lore.example.com
  syncPolicy:
    syncOptions:
      - CreateNamespace=false
```

The values start from the chart's `values.minimal.example.yaml` and differ from it in four ways:

- **No `secrets:` values.** The file sets the App's ID, key, installation ID and client, and a model key there. Here you create the Secrets yourself, and `secrets.create: false` says so.
- **`namespaces: []`**, which the file does not have.
- **Real hostnames with TLS.** The file is written for a trial on plain HTTP: it sets `ingressTls: false` and uses `http://` and `ws://` addresses. The example leaves that line out, uses `https://` and `wss://`, and names a `clusterIssuer`, as the GKE and AKS example files do. Without cert-manager, remove `clusterIssuer` and create the TLS Secrets yourself.
- **Placeholders** for the organization and the App's slug where the file says `CHANGE-ME`.

Everything else is the file's: the ingress class, the four ingresses, and the addresses under `lore-api`, `lore-ui` and `lore-stations`. With your own databases, also set `LORE_DB_HOST` as your cluster's page says.

The example has no `automated` sync policy. You start each sync yourself, and nothing is pruned without you.

## Upgrade

1. Compare the new chart's example values with yours, as for an upgrade with Helm.
2. Coming from release 1.3.0, follow [Upgrade from 1.3.0 to 2.2.0](/lore/upgrade/from-1-3-0-to-2-2-0/#upgrade-with-argo-cd): it names the Secrets you create before the sync. Coming from another release before 2.0.0, read [Upgrade with Helm](/lore/upgrade/helm/) first. The decision about the shared token applies to you unchanged. The step that protects `lore-floor` does not: it belongs to the `lore-databases` chart.
3. Change `targetRevision` to the new version. With a constraint, a new chart version that matches is picked up by itself.
4. Look at what the sync would change and remove, then sync.
5. Sync a second time. Nothing should change, and no pod should restart. If a Secret or a token changes between two syncs, a value from the first section is missing.

## Roll back

The rollback of [Upgrade with Helm](/lore/upgrade/helm/#roll-back-from-the-github-decides-access-release) is two upgrades: one of the release you run with `lore-platform.lore-api.rollbackCleanup.enabled` set to `true`, then the install of the older release without it. With Argo CD that is two syncs: add the setting to your values and sync, then change `targetRevision` to the older release, remove the setting and sync again. This has not been tested with Argo CD.

## Not tested yet

- A first sync, where the upgrade check and the upgrade cleanup run before `lore-api` exists.
- Secrets and namespaces of the chart as hooks under Argo CD. This page avoids both.
- Whether a sync keeps the keys you added to `agent-secrets`.
- What automatic pruning removes when a newer chart stops rendering an object.
- The rollback.
