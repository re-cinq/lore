# Upgrade from 1.3.0 to 2.3.0

This guide upgrades a Lore install from release 1.3.0 to release 2.3.0, with Argo CD or with Helm. Plan a maintenance window: Lore's API is unavailable for a few minutes while the upgrade runs.

> **Important: create the new Secrets before you upgrade.** If you manage Lore's Secrets yourself (`secrets.create: false`, the usual setup with Argo CD), release 2.3.0 needs five additions that release 1.3.0 did not have. Create all of them first, as described in [New Secrets](#new-secrets). Do not change the chart version or sync before they exist.
>
> **If a Secret is missing, the upgrade cannot complete, and Lore can be unavailable until every one of them exists:**
>
> - Lore's new components do not start without their Secrets.
> - Under Argo CD the sync does not finish. The application stays out of sync or in progress and keeps retrying, and it does not always show a clear failure.
> - If the two copies of the stations token differ, Lore's scheduled work is refused.
>
> Release 2.3.0 checks for these Secrets before it replaces anything, and names what is missing. Release 2.1.0 does not, so upgrade to 2.3.0, not to 2.1.0.

Terms used in this guide: **your values file** is the file of settings Lore was installed with. Under Argo CD it is the values of the application.

## Prerequisites

- **The new Secrets exist,** if you manage Lore's Secrets yourself. See [New Secrets](#new-secrets).
- **A backup of both databases,** `lore-db` and `floor-db` in the namespace `lore-db`. The upgrade changes the database schema, and a rollback does not revert it.
- **No agent run in progress.** In Lore's web UI, the **Assembly runs** page shows no run as running or queued. Switch off the loops of each repository for the duration of the upgrade. A run that is in progress across the upgrade loses its access to Lore and may fail.
- **Helm 3.10 or newer,** and `kubectl` access to the cluster.
- **A copy of your 1.3.0 values file.** A rollback needs it unchanged.
- **The GitHub App's client ID and client secret** are in the Secret `github-app-credentials` in the namespace `lore-api`, under the keys `client-id` and `client-secret`. [GitHub setup](../github-setup.md) describes where to find them.

## New Secrets

This section applies when you manage Lore's Secrets yourself (`secrets.create: false`), which is the usual setup with Argo CD. With Helm the chart creates these Secrets by default, and you can skip it.

Release 2.3.0 requires the following, in addition to the Secrets of 1.3.0. **Create all five before you change the chart version or sync.** An upgrade that starts without them cannot complete, and Lore can be unavailable until they exist.

| Secret | Namespace | Key | Value |
| ------ | --------- | --- | ----- |
| `lore-station-token` | `lore-stations` | `token` | a random string of at least 32 characters |
| `lore-api-station-token` | `lore-api` | `token` | the same value as `lore-station-token` |
| `lore-gateway-token` | `lore-api` | `token` | a random string of at least 32 characters |
| `github-app-credentials` (existing) | `lore-api` | `webhook-secret` (new key) | a random string of at least 32 characters |
| `floor-api` (existing) | `lore-floor` | `gatewaySigningKey` (new key) | an Ed25519 private key, PEM, PKCS#8 |

Create them with the tool that manages your Secrets, for example your secret store operator. With `kubectl` and OpenSSL 1.1.1 or newer:

```bash
STATION_TOKEN=$(openssl rand -hex 32)
kubectl -n lore-stations create secret generic lore-station-token --from-literal=token="$STATION_TOKEN"
kubectl -n lore-api create secret generic lore-api-station-token --from-literal=token="$STATION_TOKEN"
unset STATION_TOKEN

kubectl -n lore-api create secret generic lore-gateway-token --from-literal=token="$(openssl rand -hex 32)"

kubectl -n lore-api patch secret github-app-credentials --type merge \
  -p "{\"stringData\":{\"webhook-secret\":\"$(openssl rand -hex 32)\"}}"

kubectl -n lore-floor patch secret floor-api --type merge \
  -p "{\"data\":{\"gatewaySigningKey\":\"$(openssl genpkey -algorithm ed25519 | base64 | tr -d '\n')\"}}"
```

The upgrade verifies these Secrets before it changes anything. See [If the upgrade stops](#if-the-upgrade-stops).

## Changes to your values file

### Keep the shared token (required)

Repositories onboarded on 1.3.0 authenticate their CI with the shared token. Release 2.3.0 accepts that token only when the values name its Secret. Add:

```yaml
lore-platform:
  lore-api:
    ingestTokenSecret:
      name: lore-ingest-token
  lore-mcp-gateway:
    ingestTokenSecret:
      name: lore-ingest-token
```

Without these entries, the Lore workflows of every onboarded repository fail after the upgrade. You remove them later, once every repository has moved off the shared token.

### GitHub Enterprise Server only

An install that sets `GITHUB_HOST` must state how the CI of its repositories authenticates. Lore's API does not start without this setting.

```yaml
lore-platform:
  lore-api:
    env:
      LORE_CI_IDENTITY_TOKENS: "false" # "true" for GitHub identity tokens
```

### OpenAI-compatible model services only

An install that sets `LORE_LLM_PROVIDER: openai` must also set `LORE_FACT_MODEL` to the model or deployment name, under both `lore-platform.lore-api.env` and `lore-platform.lore-stations.env`.

## Upgrade with Argo CD

This procedure is for an application that deploys the published `lore-install` chart, with the databases installed by the `lore-databases` chart.

1. **Create the new Secrets.** Follow [New Secrets](#new-secrets), then confirm that all of them exist:

   ```bash
   kubectl -n lore-stations get secret lore-station-token
   kubectl -n lore-api get secret lore-api-station-token lore-gateway-token
   kubectl -n lore-api get secret github-app-credentials -o jsonpath='{.data.webhook-secret}' | wc -c
   kubectl -n lore-floor get secret floor-api -o jsonpath='{.data.gatewaySigningKey}' | wc -c
   ```

   The first two commands list three Secrets. The last two print a number above 0. Do not continue until they do.

2. Upgrade the databases chart:

   ```bash
   helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.3.0 -n lore-db
   kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
   ```

3. In one change to the application, add the entries of [Changes to your values file](#changes-to-your-values-file) and set the chart version:

   ```yaml
   targetRevision: 2.3.0
   ```

4. Let Argo CD sync, then go to [Verify the upgrade](#verify-the-upgrade).

## Upgrade with Helm

1. On an install created with Helm 4 and `--create-namespace`, restore the protection of the namespace `lore-floor`. The command is safe on every install:

   ```bash
   kubectl annotate namespace lore-floor helm.sh/resource-policy=keep --overwrite
   ```

2. Upgrade the databases chart, then Lore, with your updated values file:

   ```bash
   helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.3.0 -n lore-db
   kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
   helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install --version 2.3.0 \
     -n lore-floor -f my-values.yaml --wait --timeout 15m
   ```

3. Go to [Verify the upgrade](#verify-the-upgrade).

## Verify the upgrade

```bash
kubectl get pods -A | grep '^lore'
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
curl -s https://<api host>/healthz
```

Every pod is `Running` or `Completed`, the image tag is `v2.3.0`, and the last command returns `{"status":"ok"}`. Under Argo CD the application is `Synced` and `Healthy` at revision `2.3.0`. Then sign in to Lore's web UI and switch the loops back on.

## If the upgrade stops

Before it replaces anything, the upgrade runs a pre-upgrade check, the job `lore-api-upgrade-check` in the namespace `lore-api`. When the check fails, the upgrade stops, nothing is changed, and release 1.3.0 keeps serving. Read its log:

```bash
kubectl -n lore-api logs job/lore-api-upgrade-check
```

| Message | Resolution |
| ------- | ---------- |
| `Secret <namespace>/<name> is missing (key <key>)` or `has no key <key>` | Create the Secret or key. See [New Secrets](#new-secrets). |
| `... must hold the same value` | Store the same value in `lore-station-token` and `lore-api-station-token`. |
| `<setting> is not set` | The named setting of the GitHub App is missing from `github-app-credentials`. See [GitHub setup](../github-setup.md). |
| `installation lacks the Members (read) permission` | An owner of the GitHub organization approves the permission for the App. |

After the correction, sync again or repeat the `helm upgrade` command. If the databases chart reports `upgrade stopped to protect lore-floor`, run step 1 of [Upgrade with Helm](#upgrade-with-helm) and repeat the command.

The check runs under its own service account, `lore-api-upgrade-check`. The chart grants it read access to the Secrets Lore requires, by name, in the namespaces `lore-api`, `lore-stations`, `lore-ui` and `lore-floor`. A cluster that restricts which objects a chart may create must allow these Role and RoleBinding objects.

## After the upgrade

1. **Enable the GitHub App's webhook.** In the App's settings on GitHub, under **Webhook**, set **Active**, the URL `https://<api host>/api/webhook/github-app`, and the secret stored under the key `webhook-secret` of `github-app-credentials`. Leave the event subscriptions empty.
2. **Move the organization name in your values file** from `lore-platform.lore-api.env.GITHUB_ORG` to `global.github.org`, and apply the change. Keep your 1.3.0 values file as it is.
3. **Move the repositories off the shared token,** at a time of your choosing. Follow [Move repositories off the shared token](README.md#move-repositories-off-the-shared-token), then remove the entries of [Keep the shared token](#keep-the-shared-token-required).
4. **Remove the former OAuth App.** Lore signs users in through the GitHub App. The separate OAuth App on GitHub can be deleted. Its Secret `lore-github-oauth` and the values `secrets.githubOAuth` are no longer required; keep them only while a rollback to an earlier release is possible.

## Roll back

A rollback returns the install to release 1.3.0. It does not revert the database schema, and it is not supported once repositories have moved off the shared token.

1. Make sure no agent run is in progress, as for the upgrade.
2. Run the rollback cleanup on the release you are running. It stops Lore's API and ends all sessions.
   - With Helm: repeat the `helm upgrade` command for version `2.3.0` with `--set lore-platform.lore-api.rollbackCleanup.enabled=true`.
   - With Argo CD: add `lore-platform.lore-api.rollbackCleanup.enabled: true` to the application's values and sync. Wait until Lore's API has no running pod.
3. Install release 1.3.0 with your unchanged 1.3.0 values file. With Argo CD, set `targetRevision: 1.3.0` and restore the 1.3.0 values in the same change.
4. Verify that Lore's API is running, and sign in.

For an install with Utopia enabled, or with repositories onboarded after the upgrade, read [Roll back](README.md#roll-back-from-the-github-decides-access-release) before you start.
