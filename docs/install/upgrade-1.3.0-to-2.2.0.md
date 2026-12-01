# Upgrade from 1.3.0 to 2.2.0

This page takes an install from release 1.3.0 to release 2.2.0. Go through the list once, then follow [With Argo CD](#with-argo-cd) or [With Helm](#with-helm). The upgrade itself took under five minutes in our runs, and Lore's API is down for part of that time.

Every detail is in the [upgrade reference](upgrade-1.3.0-to-2.1.0.md). It was written for 2.1.0, and it says for each claim whether it was measured.

## Before you start

Three terms: **your values file** is the file of settings you installed Lore with. **A sync** is Argo CD applying the chart and your values. **The check before the upgrade** is a job the new release runs by itself before it changes anything.

1. **Back up both databases.** The upgrade changes them, and going back does not change them back. [How](upgrade-1.3.0-to-2.1.0.md#back-up-both-databases)
2. **No agent run is running or queued.** A run that crosses the upgrade loses its access to Lore and most likely fails. [How](upgrade-1.3.0-to-2.1.0.md#let-running-agents-finish)
3. **Keep the shared token.** Add the two entries below to your values file, or the CI of every onboarded repository fails after the upgrade. [Why](upgrade-1.3.0-to-2.1.0.md#keep-the-shared-token-through-the-upgrade)
4. **If you create Lore's Secrets yourself, create the five additions.** [Create the five additions](#create-the-five-additions) has the commands. With Helm the chart creates them.
5. **On GitHub Enterprise, say how CI authenticates.** Set `LORE_CI_IDENTITY_TOKENS` to `"true"` or `"false"`, or Lore's API does not start. [How](upgrade-1.3.0-to-2.1.0.md#on-github-enterprise-choose-how-ci-authenticates)
6. **With Helm 4, protect the namespace `lore-floor`.** One command, in [With Helm](#with-helm). Without it the first step stops, and nothing is changed.
7. **Keep your 1.3.0 values file.** You need it unchanged if you ever go back. [Roll back](#roll-back)

The two entries of item 3:

```yaml
lore-platform:
  lore-api:
    ingestTokenSecret:
      name: lore-ingest-token
  lore-mcp-gateway:
    ingestTokenSecret:
      name: lore-ingest-token
```

## Create the five additions

Only for an install where you create Lore's Secrets yourself, as with `secrets.create: false` under Argo CD. Run this before you change the chart version. It prints no value.

```bash
# 1 and 2. The stations token: one value, in two Secrets.
STATION_TOKEN=$(openssl rand -hex 32)
kubectl -n lore-stations create secret generic lore-station-token --from-literal=token="$STATION_TOKEN"
kubectl -n lore-api create secret generic lore-api-station-token --from-literal=token="$STATION_TOKEN"
unset STATION_TOKEN
# 3. The MCP gateway's own token.
kubectl -n lore-api create secret generic lore-gateway-token --from-literal=token="$(openssl rand -hex 32)"
# 4. A new key in a Secret you have: the secret of the GitHub App's webhook.
kubectl -n lore-api patch secret github-app-credentials --type merge \
  -p "{\"stringData\":{\"webhook-secret\":\"$(openssl rand -hex 32)\"}}"
# 5. A new key in a Secret you have: the floor's signing key.
kubectl -n lore-floor patch secret floor-api --type merge \
  -p "{\"data\":{\"gatewaySigningKey\":\"$(openssl genpkey -algorithm ed25519 | base64 | tr -d '\n')\"}}"
```

The last command needs OpenSSL 1.1.1 or newer. The `openssl` of macOS cannot make this key: [the reference](upgrade-1.3.0-to-2.1.0.md#create-the-five-additions-to-your-own-secrets) has another command for it.

Then run the block under [Check all requirements at once](upgrade-1.3.0-to-2.1.0.md#check-all-requirements-at-once). Every line that starts with `2` must say `met`. Line 9 no longer matters: 2.2.0 does not ask for the Secret `lore-github-oauth`.

## With Argo CD

For an application that deploys the published `lore-install` chart, with the databases installed beside it by Helm.

**1. Upgrade the databases chart.**

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.2.0 -n lore-db
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

You see `STATUS: deployed`, then `condition met` twice. The database pods are not restarted.

**2. Set the new version.** In one change, add the values of [Before you start](#before-you-start) to the application and set:

```yaml
targetRevision: 2.2.0
```

**3. Check.** Wait for the sync, then run:

```bash
kubectl -n argocd get application lore \
  -o jsonpath='{.status.sync.status}/{.status.health.status}/{.status.sync.revision}{"\n"}'
curl -s https://<api host>/healthz
```

You see `Synced/Healthy/2.2.0` and `{"status":"ok"}`. A second sync changes nothing.

## With Helm

**1. With Helm 4, protect the namespace.** It does no harm on other installs.

```bash
kubectl annotate namespace lore-floor helm.sh/resource-policy=keep --overwrite
```

**2. Upgrade the databases chart, then Lore.** Use your values file with the entries of [Before you start](#before-you-start).

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.2.0 -n lore-db
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install --version 2.2.0 \
  -n lore-floor -f my-values.yaml --wait --timeout 15m
```

You see `STATUS: deployed` for both charts.

**3. Check.** `kubectl get pods -A | grep '^lore'` shows every pod as `Running` or `Completed`, and `curl -s https://<api host>/healthz` prints `{"status":"ok"}`.

## If the upgrade stops

In 2.2.0 the check before the upgrade reads every Secret the new release needs. When something is missing it stops before anything is replaced, and 1.3.0 keeps serving. Read what it names:

```bash
kubectl -n lore-api logs job/lore-api-upgrade-check
```

```text
[lore] Secret lore-api/lore-gateway-token is missing (key token)
[lore] Secret lore-floor/floor-api has no key gatewaySigningKey
[lore] Nothing was changed. The Secrets and their keys are listed in deploy/install/README.md: create what is missing, then upgrade again
```

Create what is missing and sync again, or run the same `helm upgrade` again. Other lines you may meet:

- `... must hold the same value`: the two copies of the stations token differ. Store one value in both.
- `[lore] GITHUB_APP_CLIENT_ID is not set`: a setting of the GitHub App is missing. [What the check asks for](upgrade-1.3.0-to-2.1.0.md#what-the-check-asks-for)
- `upgrade stopped to protect lore-floor`: do step 1 of [With Helm](#with-helm), then upgrade the databases chart again.

If the check passed and a pod still does not start, read [Things you may see](upgrade-1.3.0-to-2.1.0.md#things-you-may-see).

## After the upgrade

- **Switch on the webhook of the GitHub App.** Lore works without it and says so in its log. [How](upgrade-1.3.0-to-2.1.0.md#switch-on-the-webhook-of-the-github-app)
- **Move the name of your organization** to its new place in the values file. [How](upgrade-1.3.0-to-2.1.0.md#move-the-organization-to-its-new-place-in-the-values)
- **Move the repositories off the shared token,** when you are ready. Nothing forces a date. [How](upgrade-1.3.0-to-2.1.0.md#move-the-repositories-off-the-shared-token)
- **Delete the old OAuth app on GitHub.** Nothing uses it. Its Secret `lore-github-oauth` may go too, unless you might return to 2.1.0 or older.

## Roll back

1. Let running agents finish, as before the upgrade.
2. Add `lore-platform.lore-api.rollbackCleanup.enabled: true` to your values, on the version you run, and upgrade or sync. Lore's API stops.
3. In one change, set the version back to `1.3.0` and put back your 1.3.0 values file.
4. The changes to the databases stay. A repository that has moved off the shared token does not work on 1.3.0.

Read [Roll back](upgrade-1.3.0-to-2.1.0.md#roll-back) in full first. We ran it from 2.1.0, with Helm and with Argo CD, and not from 2.2.0.

**What was measured.** The refusals above and the upgrade under Argo CD were run on a build of 2.2.0 made before the release. The same run against the published 2.2.0 charts had not finished when this page was written.
