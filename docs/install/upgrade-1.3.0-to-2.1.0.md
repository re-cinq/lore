# Upgrade from 1.3.0 to 2.1.0

**Most readers want the short page: [Upgrade from 1.3.0 to 2.2.0](upgrade-1.3.0-to-2.2.0.md).** This page is the reference behind it. It has every requirement, every message and what was measured, and it describes release 2.1.0.

This page takes an install from release 1.3.0 to release 2.1.0. Read [Requirements before you upgrade](#requirements-before-you-upgrade) first and meet every one that applies to you. Then follow [With Helm](#with-helm) when you run `helm upgrade` yourself, or [With Argo CD](#with-argo-cd) when an Argo CD application deploys the `lore-install` chart. Both end at [After the upgrade](#after-the-upgrade).

**The newest release is 2.2.0.** This page takes an install to 2.1.0, and what it says was measured on 2.1.0. To go to 2.2.0, follow the same steps and write `2.2.0` where the commands and the application say `2.1.0`. Two requirements are lighter in 2.2.0:

- Requirement 2: the check before the upgrade now reads every Secret the new release needs. When one of the five additions is missing, or the two copies of the stations token differ, the upgrade stops before anything is replaced, names what is missing, and 1.3.0 keeps running. On 2.1.0 the same mistake stops Lore's API.
- Requirement 9: 2.2.0 no longer asks for the Secret `lore-github-oauth`. Keep it while you might return to 2.1.0 or older.

Both were run under Argo CD on a build of 2.2.0 made before the release. A run against the published 2.2.0 charts is not on this page yet.

## Requirements before you upgrade

Every row is something that must be true before you start. The rows are in order of what goes wrong when one is not met: first the ones that stop Lore or put data at risk, then the ones that only stop the upgrade, then the rest. The last column links to how to meet it.

Three terms used below:

- **The check before the upgrade** is a job that the new release runs by itself before it changes anything. It looks at the install and stops the upgrade when something is missing. In your cluster its name is `lore-api-upgrade-check`, in the namespace `lore-api`.
- **Your values file** is the file of settings you installed Lore with. With Argo CD it is the values in your application.
- **A sync** is Argo CD applying the chart and your values to the cluster.

| No. | Requirement | Applies to | If it is not met | How |
| --- | ----------- | ---------- | ---------------- | --- |
| 1 | You have a backup of both databases. With Utopia enabled, you also have a backup of Utopia's own database and data. | Every install | The upgrade changes the databases, and going back to 1.3.0 does not change them back. Without a backup you cannot return to the data as it was. | [Back up both databases](#back-up-both-databases) |
| 2 | The five additions to Lore's Secrets exist, and the two copies of the stations token are equal. The table under this one names them. | Only if you create Lore's Secrets yourself, as with Argo CD | If the fourth is missing, the upgrade stops before any part of Lore is replaced. With only the fourth in place, the check before the upgrade does not object, Lore's API is stopped and does not come back until the second and the third exist, and Argo CD shows the upgrade as still in progress, not as failed. If only the first is missing, nothing reports it: every screen says healthy, and Lore's API refuses the calls of Lore's scheduled work. All of this was measured on 2.1.0 under Argo CD. | [Create the five additions to your own Secrets](#create-the-five-additions-to-your-own-secrets) |
| 3 | Your values file says how the CI of your repositories proves who it is to Lore: the setting `LORE_CI_IDENTITY_TOKENS` is `"true"` or `"false"`. | Only on GitHub Enterprise, which is an install whose values set `GITHUB_HOST` | Lore's API is stopped and does not come back until you add the setting. We measured that 2.1.0 refuses to start without it. That the check before the upgrade lets such an install through first is read from the code, not measured. | [On GitHub Enterprise choose how CI authenticates](#on-github-enterprise-choose-how-ci-authenticates) |
| 4 | The key that encrypts sign-in tokens has the form 2.1.0 accepts: 64 hexadecimal characters (`0`-`9`, `a`-`f` or `A`-`F`), or 32 bytes written in base64. It is the key `key` of the Secret `lore-user-token-key` in the namespace `lore-api`. | Only if you made that key yourself. A key the chart generated has the right form | Lore's API is stopped and does not come back until the key has the right form. The check before the upgrade only sees that the key is there. We read this from the code and did not try it. | [Check the key that encrypts sign-in tokens](#check-the-key-that-encrypts-sign-in-tokens) |
| 5 | You have decided about the shared token. While anything still presents it, your values file holds the two entries that keep it. That is the CI of every repository onboarded on 1.3.0, and also a developer's Lore adapter, a script or another tool that was given the token. | Every install | Lore keeps running, but from the upgrade on it refuses the shared token. The Lore workflows of every repository onboarded on 1.3.0 fail, and so does every other caller that presents the token, until you add the entries and upgrade again. | [Keep the shared token through the upgrade](#keep-the-shared-token-through-the-upgrade) |
| 6 | No agent run is in progress when you upgrade: none is running and none is queued. | Every install that runs agents | An agent that 1.3.0 started loses its access to Lore's context in the middle of its run: 2.1.0 refuses the fixed token such an agent presents. We read this from the code and did not try it. | [Let running agents finish](#let-running-agents-finish) |
| 7 | Your values file sets the four new secret values, beside every other secret value the chart would otherwise generate. | Only if Argo CD deploys the chart and the chart writes Lore's Secrets from your values | Each sync gives these four a new value. We did not try this. | [If the chart writes your Secrets under Argo CD](#if-the-chart-writes-your-secrets-under-argo-cd) |
| 8 | The Secret of the GitHub App holds the App's client ID and a client secret: the keys `client-id` and `client-secret` of the Secret `github-app-credentials` in the namespace `lore-api`. | Every install. The example values of 1.3.0 did not set them | The upgrade stops before any part of Lore is replaced, and 1.3.0 keeps running. We did not try an upgrade without them. | [Add the sign-in client of the GitHub App](#add-the-sign-in-client-of-the-github-app) |
| 9 | The Secret `lore-github-oauth` in the namespace `lore-api` keeps two entries that are not empty, `client-id` and `client-secret`. Any text will do. 2.1.0 does not use them, but it does not run without them. | Every install. 1.3.0 needed the Secret too | The upgrade stops before any part of Lore is replaced, and 1.3.0 keeps running. Lore's API itself also refuses to start when one of the two is empty. | [Keep the two entries of the old OAuth app](#keep-the-two-entries-of-the-old-oauth-app) |
| 10 | Everything else the check before the upgrade asks for is in place: the GitHub App's id, private key and installation id, and the name of your organization. The GitHub App is installed on that organization, and its permission to read the organization's members is approved. The cluster can reach GitHub. | Every install. 1.3.0 needed these too | The upgrade stops before any part of Lore is replaced, and 1.3.0 keeps running. | [What the check asks for](#what-the-check-asks-for) |
| 11 | Your values file names the model for Lore's own calls, `LORE_FACT_MODEL`, in each place that sets `LORE_LLM_PROVIDER` to `openai`. | Only if your values set `LORE_LLM_PROVIDER: openai`, as for Azure OpenAI or another OpenAI-compatible service | The upgrade stops before anything changes, with a message that names the setting. We read this from the chart and did not try it. | [Name the model for an OpenAI-compatible service](#name-the-model-for-an-openai-compatible-service) |
| 12 | The namespace `lore-floor` carries its protection mark again. | Only if Lore was installed with Helm 4 and `--create-namespace`, as the 1.3.0 guides said | The upgrade of the databases chart stops before anything changes. | [Protect the namespace on a Helm 4 install](#protect-the-namespace-on-a-helm-4-install) |
| 13 | You upgrade the databases chart, `lore-databases`, before Lore's chart, `lore-install`, and to the same version. | Every install | This is the order the charts are made for. We did not try the other order. | Step 1 of [With Helm](#with-helm) and of [With Argo CD](#with-argo-cd) |
| 14 | You have Helm 3.10 or newer. | Every install. With Argo CD it is for the databases chart | The charts are made for Helm 3.10 and newer. We ran the upgrade with Helm 4.3.2 only. | [Check your tools](#check-your-tools) |
| 15 | You know what a return to 1.3.0 does not undo: the changes to the databases, and a repository that has moved off the shared token. You know that a return has steps of its own that come before the older release is installed, and you keep your 1.3.0 values file. | Every install | Nothing at the upgrade. It matters on the day you want to go back. | [Roll back](#roll-back) |

The five additions of requirement 2:

| No. | Secret | Namespace | Key | What it must hold |
| --- | ------ | --------- | --- | ----------------- |
| 1 | `lore-station-token` | `lore-stations` | `token` | at least 32 characters |
| 2 | `lore-api-station-token` | `lore-api` | `token` | the same value as the first |
| 3 | `lore-gateway-token` | `lore-api` | `token` | at least 32 characters |
| 4 | `github-app-credentials`, which you have | `lore-api` | `webhook-secret`, a new key | at least 32 characters |
| 5 | `floor-api`, which you have | `lore-floor` | `gatewaySigningKey`, a new key | a private key of the kind Ed25519 |

With Helm, and whenever the chart writes Lore's Secrets, the chart creates these five by itself and requirement 2 does not apply.

Two things 2.1.0 asks for are not requirements before the upgrade. You do them afterwards: switching on the webhook of the GitHub App, and moving the name of your organization to its new place in the values file. [After the upgrade](#after-the-upgrade) has both.

### Check all requirements at once

Paste this block into a shell that has `kubectl` on the cluster's context, and `helm`. It prints one line for each requirement it can check from the cluster. It prints names and lengths, never a value, so you can send us the output.

```bash
say() { printf '%-8s %s\n' "$1" "$2"; }
size() { kubectl -n "$1" get secret "$2" -o jsonpath="{.data.$3}" 2>/dev/null | base64 -d 2>/dev/null | wc -c | tr -d ' '; }
need() { if [ "$(size "$2" "$3" "$4")" -ge "$5" ]; then say "met" "$1"; else say "NOT MET" "$1"; fi; }
digest() { kubectl -n "$1" get secret "$2" -o jsonpath='{.data.token}' 2>/dev/null | openssl dgst -sha256; }
setting() { kubectl -n "$1" get deployment "$2" -o jsonpath="{.spec.template.spec.containers[0].env[?(@.name==\"$3\")].value}" 2>/dev/null; }

say "by hand" "1  a backup of both databases exists, and of Utopia's database where Utopia is enabled"
need "2  lore-stations/lore-station-token, key token (own Secrets only)" lore-stations lore-station-token token 32
need "2  lore-api/lore-api-station-token, key token (own Secrets only)" lore-api lore-api-station-token token 32
if [ "$(size lore-stations lore-station-token token)" -gt 0 ] && [ "$(digest lore-stations lore-station-token)" = "$(digest lore-api lore-api-station-token)" ]; then
  say "met" "2  the two copies of the stations token are equal (own Secrets only)"
else
  say "NOT MET" "2  the two copies of the stations token are equal (own Secrets only)"
fi
need "2  lore-api/lore-gateway-token, key token (own Secrets only)" lore-api lore-gateway-token token 32
need "2  lore-api/github-app-credentials, key webhook-secret (own Secrets only)" lore-api github-app-credentials webhook-secret 32
signing_key() { kubectl -n lore-floor get secret floor-api -o jsonpath='{.data.gatewaySigningKey}' 2>/dev/null | base64 -d 2>/dev/null; }
if signing_key | openssl pkey -noout -text 2>/dev/null | grep -q '^ED25519 Private-Key'; then
  say "met" "2  lore-floor/floor-api, key gatewaySigningKey is an Ed25519 key (own Secrets only)"
elif openssl genpkey -algorithm ed25519 >/dev/null 2>&1 || ! signing_key | head -1 | grep -q 'BEGIN PRIVATE KEY'; then
  say "NOT MET" "2  lore-floor/floor-api, key gatewaySigningKey is an Ed25519 key (own Secrets only)"
else
  say "by hand" "2  lore-floor/floor-api, key gatewaySigningKey is a private key; this openssl cannot tell its kind (own Secrets only)"
fi
if [ -n "$(setting lore-api lore-api GITHUB_HOST)" ]; then
  say "by hand" "3  GitHub Enterprise: LORE_CI_IDENTITY_TOKENS is set in your values file"
else
  say "met" "3  not on GitHub Enterprise, no setting needed"
fi
sign_in_key() { kubectl -n lore-api get secret lore-user-token-key -o jsonpath='{.data.key}' 2>/dev/null | base64 -d 2>/dev/null; }
sign_in_key_size=$(size lore-api lore-user-token-key key)
if { [ "$sign_in_key_size" -eq 64 ] && sign_in_key | grep -Eq '^[0-9a-fA-F]{64}$'; } || { [ "$sign_in_key_size" -ge 43 ] && [ "$sign_in_key_size" -le 44 ] && sign_in_key | grep -Eq '^[A-Za-z0-9+/_-]{43}=?$'; }; then
  say "met" "4  lore-api/lore-user-token-key, key key has the form 2.1.0 accepts"
else
  say "NOT MET" "4  lore-api/lore-user-token-key, key key has the form 2.1.0 accepts"
fi
say "by hand" "5  the two entries that keep the shared token are in your values file, while anything still presents it"
say "by hand" "6  no agent run is running or queued"
say "by hand" "7  the four new secret values are in your values file (Argo CD with chart-written Secrets only)"
need "8  lore-api/github-app-credentials, key client-id" lore-api github-app-credentials client-id 1
need "8  lore-api/github-app-credentials, key client-secret" lore-api github-app-credentials client-secret 1
need "9  lore-api/lore-github-oauth, key client-id (GITHUB_OAUTH_CLIENT_ID)" lore-api lore-github-oauth client-id 1
need "9  lore-api/lore-github-oauth, key client-secret (GITHUB_OAUTH_CLIENT_SECRET)" lore-api lore-github-oauth client-secret 1
need "10 lore-api/github-app-credentials, key app-id" lore-api github-app-credentials app-id 1
need "10 lore-api/github-app-credentials, key private-key" lore-api github-app-credentials private-key 1
need "10 lore-api/github-app-credentials, key installation-id" lore-api github-app-credentials installation-id 1
for part in lore-api/lore-api lore-stations/lore-stations; do
  if [ "$(setting "${part%/*}" "${part#*/}" LORE_LLM_PROVIDER)" = openai ] && [ -z "$(setting "${part%/*}" "${part#*/}" LORE_FACT_MODEL)" ]; then
    say "NOT MET" "11 ${part#*/} names LORE_FACT_MODEL for its OpenAI-compatible service"
  else
    say "met" "11 ${part#*/} needs no model name, or has one"
  fi
done
if [ "$(kubectl get namespace lore-floor -o jsonpath='{.metadata.annotations.helm\.sh/resource-policy}' 2>/dev/null)" = keep ]; then
  say "met" "12 the namespace lore-floor is protected"
else
  say "NOT MET" "12 the namespace lore-floor is protected"
fi
helm list -A --no-headers 2>/dev/null | awk '$1 ~ /^lore/ {printf "%-8s %s\n", "info", "13 installed chart: " $(NF-1)}'
helm_version=$(helm version --template '{{.Version}}' 2>/dev/null | tr -d v)
helm_minor=${helm_version#*.}
if [ "${helm_version%%.*}" -gt 3 ] 2>/dev/null || { [ "${helm_version%%.*}" -eq 3 ] 2>/dev/null && [ "${helm_minor%%.*}" -ge 10 ]; }; then
  say "met" "14 Helm $helm_version is 3.10 or newer"
else
  say "NOT MET" "14 Helm 3.10 or newer (found: ${helm_version:-none})"
fi
say "by hand" "15 you have read what a return to 1.3.0 does not undo, and you keep your 1.3.0 values file"
```

How to read it:

- `met` and `NOT MET` are the result of a check. `by hand` is a requirement the cluster cannot show: check it yourself. `info` is a fact for you to read.
- The lines marked `(own Secrets only)` count only when you create Lore's Secrets yourself. With Helm they say `NOT MET` before the upgrade, and that is right: the chart creates these during the upgrade.
- Line 12 counts only for an install made with Helm 4. On another install `NOT MET` there stops nothing unless the upgrade of the databases chart says so.
- The line for `gatewaySigningKey` asks `openssl` for the kind of the key. It needs OpenSSL 1.1.1 or newer. With an `openssl` that does not know Ed25519, as on macOS, it says `by hand`: the key is a private key, and its kind was not checked.
- Lines 4, 8, 9 and 10 cover the settings that live in a Secret. The name of the organization, the App's installation and its permission, and the reach to GitHub are checked by the upgrade itself.
- Line 13 lists Helm releases. Under Argo CD it shows only the databases chart, because Argo CD makes no Helm release of Lore's chart. The version of Lore's chart is then the `targetRevision` of your application.
- Lines 3 and 11 read the settings of the Lore that runs now. Settings you add to your values file for the upgrade do not show there.

The block was run against a real cluster with every requirement met: 2.1.0 under Argo CD, with Secrets we created ourselves, in bash with Helm 4.3.2. It printed `met` for every line it can check. Two lines were changed after that run and were run in their new form only against the stand-in: the line for the signing key, which now asks for the kind of the key, and the line for the sign-in key, which now counts a line end. The cases with a requirement not met were run only against a stand-in for `kubectl` and `helm` that answers as a cluster would.

## Before you start

This section says how to meet each requirement. Do the parts that apply to you, in this order.

Placeholders on this page:

| Placeholder | Meaning |
| ----------- | ------- |
| `<api host>` | the host name of the Lore API |
| `<org>/<repo>` | an onboarded repository |
| `my-values.yaml` | your values file |

### Check your tools

```bash
helm version --short
kubectl config current-context
helm list -A
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

Helm is 3.10 or newer, and `kubectl` names the cluster Lore runs on. With Helm, `helm list -A` shows `lore-install-1.3.0` and `lore-databases-1.3.0`. With Argo CD it shows only `lore-databases-1.3.0`, because Argo CD makes no Helm release. The image ends in `lore-api:v1.3.0` and a digest.

To compare your values file with the new examples, pull the chart:

```bash
helm pull oci://ghcr.io/re-cinq/charts/lore-install --version 2.1.0 --untar
```

### Back up both databases

Back up the two databases, `lore-db` and `floor-db` in the namespace `lore-db`, in the way you back up databases. The upgrade adds tables and columns, and a return to 1.3.0 does not remove them.

With Utopia enabled, also back up Utopia's own database and its data. They live on volumes in the namespace `lore-floor`. The upgrade replaces Utopia's image, from `0.1.0-re.37` to `0.1.0-re.55`. Keep the Secrets `utopia-app`, `utopia-db-credentials`, `utopia-app-db-credentials` and `utopia-oauth` as they are: a restored backup needs the keys and passwords it was written with. Whether the older Utopia image can read data the newer one has written is not verified. No run had Utopia enabled.

### Add the sign-in client of the GitHub App

2.1.0 requires the GitHub App's own client, which people sign in through. 1.3.0 signed people in through it too, so an install where people sign in to Lore's web page most likely has it. The example values of 1.3.0 did not set it, so check. These commands print two numbers, never a value:

```bash
kubectl -n lore-api get secret github-app-credentials -o jsonpath='{.data.client-id}' | base64 -d | wc -c
kubectl -n lore-api get secret github-app-credentials -o jsonpath='{.data.client-secret}' | base64 -d | wc -c
```

When both numbers are above 0, go on. When one is 0:

1. On the GitHub App's settings page, copy the **Client ID**, generate a client secret, and set the **Callback URL** to `https://<api host>/api/auth/callback`. [GitHub setup](../github-setup.md) has the whole form.
2. Store the two values.
   - When the chart writes your Secrets, with Helm or with Argo CD: set `secrets.githubApp.clientId` and `secrets.githubApp.clientSecret` in your values file. The upgrade writes them into the Secret before it runs the check.
   - When you create the Secrets yourself: add the keys `client-id` and `client-secret` to the Secret `github-app-credentials` in `lore-api`.

Without them the upgrade stops at the check with `[lore] GITHUB_APP_CLIENT_ID is not set` and `[lore] GITHUB_APP_CLIENT_SECRET is not set`, and 1.3.0 keeps running. The test install had the client already. An upgrade of an install without it was not run.

### Keep the two entries of the old OAuth app

Before the GitHub App had a sign-in client of its own, people signed in through a separate OAuth app registered on GitHub. Its client ID and client secret are in the Secret `lore-github-oauth` in the namespace `lore-api`, under the keys `client-id` and `client-secret`.

Neither 1.3.0 nor 2.1.0 signs anyone in through that OAuth app. 2.1.0 still asks for the two entries: the check before the upgrade stops when one is empty, with `[lore] GITHUB_OAUTH_CLIENT_ID is not set` or `[lore] GITHUB_OAUTH_CLIENT_SECRET is not set`, and Lore's API does not start without them either. Any text that is not empty will do. On the test install both held a placeholder word, on 1.3.0 and on 2.1.0, and sign-in worked.

So leave the Secret as it is. When the chart writes your Secrets, keep `secrets.githubOAuth.clientId` and `secrets.githubOAuth.clientSecret` in your values file. These commands print two numbers, never a value, and both must be above 0:

```bash
kubectl -n lore-api get secret lore-github-oauth -o jsonpath='{.data.client-id}' | base64 -d | wc -c
kubectl -n lore-api get secret lore-github-oauth -o jsonpath='{.data.client-secret}' | base64 -d | wc -c
```

[The old OAuth app on GitHub](#the-old-oauth-app-on-github) says what you can remove after the upgrade.

### Check the key that encrypts sign-in tokens

Lore encrypts the GitHub token of each signed-in person with a key: the key `key` of the Secret `lore-user-token-key` in the namespace `lore-api`. 2.1.0 does not start unless that key is 64 hexadecimal characters (`0`-`9`, `a`-`f` or `A`-`F`), or 32 bytes written in base64. 1.3.0 did not look at its form.

A key the chart generated has the right form. Check a key you made yourself with [Check all requirements at once](#check-all-requirements-at-once), line 4. It reads the key and prints only `met` or `NOT MET`.

The check counts every byte of the key as it is stored. A line end after the key makes it `NOT MET`, because 2.1.0 does not trim the key: a key of 64 such characters with a line end after it is refused.

When it says `NOT MET` only because of a line end, store the same key again without it, for example with `kubectl create secret generic ... --from-literal=key=...`. Otherwise replace the key before the upgrade with the output of `openssl rand -hex 32`, stored the same way. People sign in again afterwards. Without this the check before the upgrade passes, Lore's API is stopped, and the new one does not start. Its log says `LORE_USER_TOKEN_ENCRYPTION_KEY must decode to 32 bytes`. We read this from the code and did not try it.

### Let running agents finish

Upgrade when no agent run is in progress: the **Assembly runs** page of Lore's web UI shows no run as running and none as queued. A queued run counts, because it was made by 1.3.0 and starts after the upgrade. Let each such run finish, or cancel it.

That page shows one moment. Lore has no single switch that holds every new run, and its loops start runs by themselves every few minutes. To be sure that none starts between your look and the upgrade, switch off the loops of each repository in its settings before the upgrade, wait until no run is running or queued, upgrade, check the install, and switch them on again. Start nothing by hand in that time: no plan, no onboarding, no review, no retry and no ticket. We did not try this.

An agent that 1.3.0 started presents a fixed token to reach Lore's context while it works. 2.1.0 refuses that token: agents it starts get a token of their own for each run. A run that is in progress across the upgrade loses its access to Lore's context and most likely fails. Start it again after the upgrade. We read this from the code. No run was in progress during the upgrades we ran, and no agent run was started after them.

### Name the model for an OpenAI-compatible service

This is for values that set `LORE_LLM_PROVIDER: openai` under `lore-platform.lore-api.env` or `lore-platform.lore-stations.env`. In each of the two places that does, set `LORE_FACT_MODEL` to the name of the model or deployment Lore's own calls use:

```yaml
lore-platform:
  lore-api:
    env:
      LORE_LLM_PROVIDER: openai
      LORE_FACT_MODEL: <model or deployment name>
  lore-stations:
    env:
      LORE_LLM_PROVIDER: openai
      LORE_FACT_MODEL: <model or deployment name>
```

Without it the upgrade stops before anything changes, with `env.LORE_FACT_MODEL is required when env.LORE_LLM_PROVIDER is openai`. 1.3.0 started without the setting and failed at the first model call. We read this from the chart and did not try it.

### On GitHub Enterprise choose how CI authenticates

This is for an install whose values set `GITHUB_HOST`. An install on github.com skips it. Add one of the two to your values file:

```yaml
lore-platform:
  lore-api:
    env:
      LORE_CI_IDENTITY_TOKENS: "false" # or "true"
```

`"true"` is GitHub identity tokens: a workflow asks GitHub for a token on every run. `"false"` is a key for each repository, kept in the repository's `LORE_INGEST_TOKEN` secret. [Move repositories off the shared token](README.md#move-repositories-off-the-shared-token) says what each needs. The choice is recorded on a repository when it is onboarded or moved, so you can still change it until then.

Without the setting the check before the upgrade passes, Lore's API is stopped, and the new one does not start. Its log says `Fatal: Error: LORE_CI_IDENTITY_TOKENS must be set to true or false when GITHUB_HOST is set`. The refusal at start and its message were measured, on a copy of the 2.1.0 `lore-api` pod with `GITHUB_HOST` set and the setting left out. That the check before the upgrade lets such an install through first is read from the code. It was not measured, because that needs a real GitHub Enterprise.

### Keep the shared token through the upgrade

Add this to your values file. With Argo CD, add it to the application's values, beside your other values:

```yaml
lore-platform:
  lore-api:
    ingestTokenSecret:
      name: lore-ingest-token
  lore-mcp-gateway:
    ingestTokenSecret:
      name: lore-ingest-token
```

Every repository onboarded on 1.3.0 holds the shared token in its `LORE_INGEST_TOKEN` secret, and its CI presents it. The same token gives full access to anything else that was handed it, such as a developer's Lore adapter or a script. 2.1.0 gives the token to no part of Lore unless the values name its Secret. Without these two names the upgrade withdraws the token: `lore-api` answers `401` to every caller that presents it, and the Lore workflows of every such repository fail.

The Secret `lore-ingest-token` stays in the cluster through the upgrade. You withdraw the token later, in [Move the repositories off the shared token](#move-the-repositories-off-the-shared-token).

Leave the entries out only when nothing presents the shared token any more: no repository's CI, no developer's Lore adapter, no script and no other tool. Before you withdraw the token, move each of those off it. For repositories, [Move repositories off the shared token](README.md#move-repositories-off-the-shared-token) says how. For other callers this page has no procedure, and none was run.

### Protect the namespace on a Helm 4 install

Run this when the install was made with Helm 4 and `--create-namespace`, which is the install command of the 1.3.0 guides. It does no harm on a namespace that is already protected.

```bash
kubectl get namespace lore-floor
kubectl annotate namespace lore-floor helm.sh/resource-policy=keep --overwrite
```

You see `lore-floor   Active` and `namespace/lore-floor annotated`.

Helm 4 with `--create-namespace` strips the protection that the databases chart put on the namespace. Without this step the upgrade of the databases chart stops with:

```text
Error: UPGRADE FAILED: execution error at (lore-databases/templates/namespaces.yaml:21:4): lore-databases: upgrade stopped to protect lore-floor. Verify the live namespace and set helm.sh/resource-policy=keep before retrying. See the Namespace safety on upgrade section in deploy/install/README.md.
```

It has changed nothing then. Run the two commands and upgrade the databases chart again. [Namespace safety on upgrade](../../deploy/install/README.md#namespace-safety-on-upgrade) has the background.

Under Argo CD the upgrade of the databases chart did not stop in the run, because nothing had run `helm` with `--create-namespace` on the namespace.

### Create the five additions to your own Secrets

This is for an install where you create Lore's Secrets yourself: the values say `secrets.create: false`, as in the Argo CD application of [With Argo CD](#with-argo-cd). Nothing else creates the five then. Do it before you change the application.

**Create and verify all five before you change the chart version.** The check before the upgrade notices only the fourth. With the fourth in place and another one missing, the upgrade goes on, stops Lore's API, and the new one does not start.

```bash
# 1 and 2. The stations token: one value, in two Secrets.
STATION_TOKEN=$(openssl rand -hex 32)
kubectl -n lore-stations create secret generic lore-station-token --from-literal=token="$STATION_TOKEN"
kubectl -n lore-api create secret generic lore-api-station-token --from-literal=token="$STATION_TOKEN"
unset STATION_TOKEN

# 3. The MCP gateway's own token.
kubectl -n lore-api create secret generic lore-gateway-token --from-literal=token="$(openssl rand -hex 32)"

# 4. The secret of the GitHub App's own webhook: a new key in a Secret you have.
kubectl -n lore-api patch secret github-app-credentials --type merge \
  -p "{\"stringData\":{\"webhook-secret\":\"$(openssl rand -hex 32)\"}}"

# 5. The floor's signing key for agent visits: a new key in a Secret you have.
kubectl -n lore-floor patch secret floor-api --type merge \
  -p "{\"data\":{\"gatewaySigningKey\":\"$(openssl genpkey -algorithm ed25519 | base64 | tr -d '\n')\"}}"
```

You see `secret/lore-station-token created`, `secret/lore-api-station-token created`, `secret/lore-gateway-token created`, `secret/github-app-credentials patched` and `secret/floor-api patched`.

Notes on the values:

- `webhook-secret` is not `lore-webhook-secret`. That one signs the webhooks of the repositories, and you have it already.
- The signing key is an Ed25519 private key in the PEM form called PKCS#8. Its first line reads `BEGIN PRIVATE KEY` between two rows of five dashes, and it is 119 bytes long.
- `openssl genpkey -algorithm ed25519` needs OpenSSL 1.1.1 or newer. The `openssl` that macOS ships is LibreSSL and answers `Algorithm ed25519 not found`: use a newer OpenSSL, or `node -e 'process.stdout.write(require("crypto").generateKeyPairSync("ed25519").privateKey.export({type:"pkcs8",format:"pem"}))'` in its place.
- If a tool such as a secret store operator owns your Secrets, add the same values there instead, the stations token in both of its Secrets.

The run used the values the chart generates for itself, which have these forms. The commands above were checked to produce the same forms. They were not themselves run against a cluster.

**Verify.** Run [Check all requirements at once](#check-all-requirements-at-once). Every line that starts with `2` must say `met`.

**If the fourth is missing.** The upgrade stops at the check, which prints:

```text
[lore] GITHUB_APP_WEBHOOK_SECRET is not set
```

The application shows `one or more synchronization tasks completed unsuccessfully` and retries. Nothing is replaced, and 1.3.0 keeps running. This was seen in the run. Add the key and sync again.

**If another one is missing.** The check does not look at the other four. This was measured on 2.1.0 under Argo CD, on an install that had only the fourth:

- Both jobs before the upgrade completed. The check did not object.
- Lore's API had no running pod. The upgrade had stopped the old one, and the new one stayed in the state `CreateContainerConfigError` with `secret "lore-api-station-token" not found`.
- The new MCP gateway pod stayed in the same state with `secret "lore-gateway-token" not found`. The old gateway pod kept running beside it.
- The new pod of the floor's API stayed in the same state with `couldn't find key gatewaySigningKey in Secret lore-floor/floor-api`. The old floor pods kept running beside it.
- The stations started on 2.1.0 without their token.
- After seven minutes Argo CD showed `Synced` and `Progressing`, with the message `waiting for healthy state of apps/Deployment/lore-api and 2 more resources`. It did not report a failure.

The table says what reads each value. Every row was measured.

| Missing | What reads it | What does not start |
| ------- | ------------- | ------------------- |
| `lore-api-station-token` (`lore-api`) | `LORE_STATION_TOKEN` of the `lore-api` deployment | Lore's API. It is down, because the upgrade has stopped the old pod |
| `lore-gateway-token` (`lore-api`) | `LORE_GATEWAY_TOKEN` of the `lore-api` deployment and of the MCP gateway's deployment | Lore's API, and the new MCP gateway pod. The old gateway pod keeps running |
| `lore-station-token` (`lore-stations`) | `LORE_STATION_TOKEN` of the scheduled jobs in `lore-stations`, and of the stations deployment, which reads it as optional | the pods of the scheduled jobs, such as `lore-stations-courier-memory-ttl`. The stations start without a token, and Lore's API refuses their calls. Nothing reports this one: Argo CD shows `Healthy` |
| key `gatewaySigningKey` of `floor-api` (`lore-floor`) | `FLOOR_GATEWAY_SIGNING_KEY` of the floor's API deployment | the new pod of the floor's API. The old floor pods keep running |

**To recover,** create what is missing with the commands above. You do not need to sync again: Kubernetes tries the waiting pods again by itself. This was measured, in this order:

1. The two tokens in `lore-api` were created: `lore-api-station-token` and `lore-gateway-token`. Within four minutes Lore's API and the MCP gateway ran on 2.1.0. Argo CD showed `Synced` and `Degraded`, with `one or more synchronization tasks completed unsuccessfully. Retrying attempt #1`. The new pod of the floor's API and one scheduled job of the stations were still waiting.
2. The key `gatewaySigningKey` was added to the Secret `floor-api`. Within four minutes Argo CD showed `Synced` and `Healthy`, with `successfully synced (no more tasks)`, and every deployment ran its 2.1.0 image. The recovery was not done yet.
3. The Secret `lore-station-token` was still missing then, and Argo CD showed `Healthy` all the same. Only the log of the stations showed it:

   ```text
   [station] pack-sync-tick: HTTP 401 {"error":"invalid token"}
   ```

4. `lore-station-token` was created with the same value as `lore-api-station-token`, and the stations were restarted. After that their calls were accepted. Only then was the recovery done.

In that run Lore's API was down for about seven minutes: from the sync until the two tokens in `lore-api` existed.

These commands show what is still waiting, and whether the stations are refused:

```bash
kubectl get pods -A | grep CreateContainerConfigError
kubectl -n <namespace> describe pod <pod> | tail -5
kubectl -n lore-stations rollout restart deploy/lore-stations
kubectl -n lore-stations rollout status deploy/lore-stations --timeout=5m
kubectl -n lore-stations logs deploy/lore-stations --since=15m | grep -c 'HTTP 401'
```

The first two name the missing Secret or key. Run the third after you create or change `lore-station-token`, and the fourth to wait until the restart is finished: the stations read their token only when they start. Run the fifth fifteen minutes after that: it counts the calls Lore's API refused in that time, and it must print `0`.

What shows that the stations' token is right is the check block: the line `the two copies of the stations token are equal` says `met`. Lore's API accepts the copy in `lore-api`, and the stations present the copy in `lore-stations`, so equal copies and a restart mean the calls are accepted. The count of `0` is only a second look: it shows that no call was refused, not that one was made. The recovery is done when no pod is waiting, the check block says `met` on every line that starts with `2`, the stations were restarted after their token was created and the restart has finished, and the count is `0`. This page has no command that shows a call of the stations being accepted. That is not verified.

### If the chart writes your Secrets under Argo CD

This is for an application whose values set the tokens under `secrets:`, so that the chart writes the Secrets. This variant was not run.

Argo CD renders the chart without reading the cluster, so a value you leave empty is generated anew on every sync. That was so on 1.3.0 too. Such an application must therefore set every value the chart would otherwise generate: `secrets.internalToken`, `secrets.webhookSecret`, `secrets.userTokenEncryptionKey`, `secrets.floor.serviceToken`, `secrets.floor.visitTokenSecret` and `secrets.floor.gitCredentialToken`, and with Utopia its passwords and secrets too. Check that yours does before you upgrade. A new value for `secrets.userTokenEncryptionKey` makes the stored GitHub tokens unreadable. For 2.1.0 set these four as well, in the forms of [Create the five additions to your own Secrets](#create-the-five-additions-to-your-own-secrets): `secrets.stationToken`, `secrets.gatewayToken`, `secrets.githubApp.webhookSecret` and `secrets.floor.gatewaySigningKey`.

Also set `secrets.ingestToken` to the shared token's value while your values name its Secret, so that the chart keeps writing `lore-ingest-token`. Whether Argo CD removes the Secrets `lore-ingest-token` and `lore-mcp-auth-token`, which 2.1.0 no longer writes by default, is not verified.

## With Helm

### Helm step 1: upgrade the databases chart

**Do.**

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.1.0 -n lore-db
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

**You see.** `STATUS: deployed`, then `condition met` twice.

**Check.** The database pods were not restarted: their age is the age of your install.

```bash
kubectl -n lore-db get pods
```

**If it fails** with `upgrade stopped to protect lore-floor`, do [Protect the namespace on a Helm 4 install](#protect-the-namespace-on-a-helm-4-install) and repeat this step.

### Helm step 2: upgrade Lore

**Do.**

```bash
helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install --version 2.1.0 \
  -n lore-floor -f my-values.yaml --wait --timeout 15m
```

**What it does by itself.** Before it replaces anything, the upgrade runs two jobs in the namespace `lore-api`. You run neither by hand.

- `lore-api-upgrade-check`, the check before the upgrade, looks at the settings `lore-api` needs and asks GitHub about the App's installation. When something is missing it fails, and the upgrade stops: no part of Lore is replaced and the databases are not changed.
- `lore-api-upgrade-cleanup` stops `lore-api`, waits until no `lore-api` pod is running, and ends every session and token that is not bound to a GitHub identity. Sessions made on 1.3.0 are bound to one and stay. It records that it ran, and a later upgrade skips its work.

It then changes the databases (job `lore-ui-migrate`), and replaces the parts of Lore.

The chart generates what 2.1.0 adds and you did not set: the Secrets `lore-station-token`, `lore-api-station-token` and `lore-gateway-token`, the key `webhook-secret` in `github-app-credentials`, and the key `gatewaySigningKey` in `floor-api`. It writes its Secrets first, before the check. So after an upgrade that stopped at the check, these Secrets and keys are already in the cluster. They do no harm to 1.3.0, and the next attempt keeps their values.

**You see.** `STATUS: deployed` and a higher `REVISION`. In the runs it took between two and a half and four minutes.

**Check.**

```bash
kubectl get pods -A | grep '^lore'
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
curl -s https://<api host>/healthz
```

Every pod is `Running` or `Completed`. The image ends in `lore-api:v2.1.0` and a digest. The last command prints `{"status":"ok"}`, or `{"status":"degraded"}` on an install with no embeddings key ([Things you may see](#things-you-may-see)).

**If it fails.** A job that succeeded is removed. A job that failed stays. Read it, fix what it names, and run the same command again:

```bash
kubectl -n lore-api get jobs
kubectl -n lore-api logs job/lore-api-upgrade-check
kubectl -n lore-api logs job/lore-api-upgrade-cleanup
```

The check prints one line for each problem, for example `[lore] GITHUB_APP_WEBHOOK_SECRET is not set`. A line that starts with `[lore] warning:` does not stop the upgrade. [What the check asks for](#what-the-check-asks-for) says where each setting comes from.

Go on to [After the upgrade](#after-the-upgrade).

## With Argo CD

This track is for an application that deploys the published `lore-install` chart, with the databases installed beside it by the `lore-databases` chart and plain Helm, as the install pages say for a tool that only renders the chart.

It was run with Argo CD v3.6.3 and an application of this form:

```yaml
spec:
  source:
    repoURL: ghcr.io/re-cinq/charts
    chart: lore-install
    targetRevision: 1.3.0
    helm:
      releaseName: lore
      valuesObject:
        secrets:
          create: false
        namespaces: []
        # ...your other values
  destination:
    server: https://kubernetes.default.svc
    namespace: lore-floor
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - ServerSideApply=true
```

With `secrets.create: false` the chart writes no Secret. You created the namespaces and every Secret of [the table of Secrets](../../deploy/install/README.md#secrets-your-values-or-your-own-secret) yourself.

**Warning: create and verify all five additions to your Secrets before you change `targetRevision`.** [Create the five additions to your own Secrets](#create-the-five-additions-to-your-own-secrets) creates them and says which part of Lore fails for which missing value.

**A change of values alone is not instant under Argo CD.** Every sync runs the check, the cleanup and the database jobs again, one after another, before it changes anything. In the run a sync that changed one value took about nine minutes, because each job's pod waited for a node. Meanwhile the application showed `OutOfSync`, `Healthy` and a running operation with the message `waiting for completion of hook batch/Job/...`, and the pods that were there kept running.

### Argo CD step 1: upgrade the databases chart

**Do.**

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.1.0 -n lore-db
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

**You see.** `STATUS: deployed`, then `condition met` twice. The database pods are not restarted.

**If it fails** with `upgrade stopped to protect lore-floor`, do [Protect the namespace on a Helm 4 install](#protect-the-namespace-on-a-helm-4-install) and repeat this step.

### Argo CD step 2: set the new chart version

**Do.** Change `targetRevision` of the application to `2.1.0`, in the same change as the values of [Before you start](#before-you-start), and let Argo CD sync.

```yaml
    targetRevision: 2.1.0
```

**What it does by itself.** The two jobs of [Helm step 2](#helm-step-2-upgrade-lore) run as the first part of the sync: `lore-api-upgrade-check`, then `lore-api-upgrade-cleanup`. Then the databases are changed and the parts of Lore are replaced. The sync took under three minutes in the run.

**You see.**

```bash
kubectl -n argocd get application lore \
  -o jsonpath='{.status.sync.status}/{.status.health.status}/{.status.sync.revision}{"\n"}'
```

It prints `Synced/Healthy/2.1.0`.

**Check.**

```bash
kubectl get pods -A | grep '^lore'
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
curl -s https://<api host>/healthz
```

Every pod is `Running` or `Completed`. The image is `ghcr.io/re-cinq/lore-api:v2.1.0` with a digest, pulled without a pull secret. The last command prints `{"status":"ok"}`, or `{"status":"degraded"}` on an install with no embeddings key.

**If it fails.** Read the application's message and the job it names:

```bash
kubectl -n argocd get application lore -o jsonpath='{.status.operationState.message}{"\n"}'
kubectl -n lore-api get jobs
kubectl -n lore-api logs job/lore-api-upgrade-check
kubectl get pods -A | grep CreateContainerConfigError
```

Fix what the job names. Argo CD retries by itself, or sync again. A pod in `CreateContainerConfigError` is a missing Secret: see [Create the five additions to your own Secrets](#create-the-five-additions-to-your-own-secrets).

### Argo CD step 3: sync once more

**Do.** Start a second sync of the same version.

**You see.** In the run it changed nothing: the same pods, and the same value in every Secret.

- The Secret `agent-secrets` in `lore-floor`, which the chart renders empty, kept its keys through both syncs.
- The jobs `lore-api-upgrade-check` and `lore-api-upgrade-cleanup` run again on every sync. That is expected. The cleanup has recorded that it ran and does nothing more.

Go on to [After the upgrade](#after-the-upgrade).

## After the upgrade

### Check that context is returned

An install without Utopia now reads context from Lore's own store. On 1.3.0 it answered an empty context unless a repository's settings said `context_backend: lore`.

**Do.** Mint a token for yourself and ask for context for an onboarded repository:

```bash
kubectl exec -n lore-api deploy/lore-api -- node dist/work/tokens/mint-emergency-token.js --operator <your name> --hours 2
curl -s -X POST https://<api host>/api/context \
  -H "Authorization: Bearer <the token it printed>" -H 'content-type: application/json' \
  -d '{"query":"conventions for building and testing","repo":"<org>/<repo>"}'
```

**You see.** A JSON answer whose `sections` are not empty. In the run it held one section, `Conventions`, with the repository's own text.

**If `sections` is empty,** the repository has nothing ingested yet, or the install is set to read from a Utopia it cannot reach. An install with `UTOPIA_API_URL` and `UTOPIA_TOKEN` set reads from Utopia.

### Switch on the webhook of the GitHub App

2.1.0 expects the App to tell Lore when it is uninstalled or loses access. Until this is done, `lore-api` logs `[github-app] App has no webhook URL configured` at start and keeps working. This step was not part of the run.

**Do.** On the App's settings page, under **Webhook**:

| Field | Value |
| ----- | ----- |
| Active | on |
| Webhook URL | `https://<api host>/api/webhook/github-app` |
| Webhook secret | the value this prints |

```bash
kubectl -n lore-api get secret github-app-credentials -o jsonpath='{.data.webhook-secret}' | base64 -d
```

Leave **Subscribe to events** empty. [GitHub setup](../github-setup.md) has the whole form and a checklist of the settings Lore cannot read back.

### Move the organization to its new place in the values

**Do.** In your values file, set the organization in the new place and delete the old entry:

```yaml
global:
  github:
    org: <org>
```

Delete `GITHUB_ORG` under `lore-platform.lore-api.env`. Then upgrade with Helm, or let Argo CD sync.

**Keep your 1.3.0 values file as it was.** 1.3.0 reads the organization only from the old entry. A return to 1.3.0 needs the old entry back, or nobody can sign in.

**Why.** The old entry reaches `lore-api` only. `global.github.org` reaches `lore-api` and the stations. The runs kept the old entry, and the upgrade worked with it. The stations read the organization for work on the repositories of several organizations and for the reviewer App.

**If the render stops** naming both settings, the two places hold different values. Keep only `global.github.org`.

### The old OAuth app on GitHub

The separate OAuth app that was registered on GitHub for sign-in is no longer used: people sign in through the GitHub App. You can delete that OAuth app on GitHub.

Do not delete the Secret `lore-github-oauth` or empty its two entries. 2.1.0 does not run without them, although it does not use them. Any text may stand in them, so you can replace the real client secret with a placeholder word. A later release is expected to stop asking for them.

1.3.0 does not sign anyone in through the OAuth app either, so a return to 1.3.0 does not need it.

### Move the repositories off the shared token

Do this when the install runs well on 2.1.0. Nothing forces a date. The full text, with every command and what each answer means, is [Move repositories off the shared token](README.md#move-repositories-off-the-shared-token). In short:

1. **Read the one-way warning there first.** After repositories have moved, a release before 2.0.0 refuses their webhook deliveries. Switch the moves on only when 1.3.0 is no longer a release you would go back to.
2. **Choose how CI authenticates, once.** Leave `LORE_CI_IDENTITY_TOKENS` empty on github.com for GitHub identity tokens, or set it to `"false"` for a key per repository.
3. **Switch the moves on.** Set `lore-platform.lore-api.env.LORE_REPOSITORY_MOVES: "true"` and upgrade or sync. Under Argo CD this sync runs every job again and is not instant.
4. **Let the hourly job run,** or start it at once with the command given there. With identity tokens it opens one pull request in each repository, "Move Lore workflows onto GitHub identity tokens", from the branch `lore/identity-token-workflow`. The job answers with a line such as `repository moves: 0 moved, 1 pending (<org>/<repo>), 0 failed`.
5. **Merge that pull request in each repository.** It replaces `lore-ingest.yml` and `lore-trace-impact.yml` whole with Lore's current form, so carry over what you changed in them. In `lore-tests.yml` it changes only the lines that authenticate.
6. **Read the move report,** `GET /api/admin/repository-moves`, until every repository has moved. A run of the job after the merge answers `repository moves: 1 moved (<org>/<repo>), 0 pending, 0 failed`.
7. **Withdraw the token.** Remove `lore-platform.lore-api.ingestTokenSecret` and `lore-platform.lore-mcp-gateway.ingestTokenSecret`, the two entries of [Keep the shared token through the upgrade](#keep-the-shared-token-through-the-upgrade), from your values file, and upgrade or sync.
8. **Check.** The shared token is answered `401`. The workflows "Lore Context Ingest" and "Lore Tests" of each repository stay green. With identity tokens the next run of the job deletes the `LORE_INGEST_TOKEN` secret it left in each repository.

Steps 1 to 8 were run with Helm and with Argo CD, with identity tokens. A key per repository was not run.

Under Argo CD the Secret `lore-ingest-token` is your own and stays in the cluster after the withdrawal. Nothing reads it then. Delete it when you are sure. The Secret `agent-secrets` kept its keys through every sync of the run.

Do not use the `ingest-secret-repair` sweep to move repositories. With identity tokens it sets the `LORE_INGEST_URL` variable of each repository and changes nothing else, and it says so in its answer.

## What the check asks for

The check before the upgrade, the job `lore-api-upgrade-check`, prints `[lore] <setting> is not set` for each of these that is empty. The Secrets are in the namespace `lore-api`.

| Setting | Where it comes from | New in 2.1.0 |
| ------- | ------------------- | ------------ |
| `GITHUB_APP_ID` | Secret `github-app-credentials`, key `app-id` | no |
| `GITHUB_APP_PRIVATE_KEY` | Secret `github-app-credentials`, key `private-key` | no |
| `GITHUB_APP_INSTALLATION_ID` | Secret `github-app-credentials`, key `installation-id` | no |
| `GITHUB_APP_CLIENT_ID` | Secret `github-app-credentials`, key `client-id` | required from 2.1.0. [Add the sign-in client of the GitHub App](#add-the-sign-in-client-of-the-github-app) |
| `GITHUB_APP_CLIENT_SECRET` | Secret `github-app-credentials`, key `client-secret` | required from 2.1.0. [Add the sign-in client of the GitHub App](#add-the-sign-in-client-of-the-github-app) |
| `GITHUB_APP_WEBHOOK_SECRET` | Secret `github-app-credentials`, key `webhook-secret` | yes. The chart generates it, or you [create it yourself](#create-the-five-additions-to-your-own-secrets) |
| `LORE_USER_TOKEN_ENCRYPTION_KEY` | Secret `lore-user-token-key`, key `key` | no |
| `GITHUB_OAUTH_CLIENT_ID` | Secret `lore-github-oauth`, key `client-id` | no. Not used, but must not be empty. [Keep the two entries of the old OAuth app](#keep-the-two-entries-of-the-old-oauth-app) |
| `GITHUB_OAUTH_CLIENT_SECRET` | Secret `lore-github-oauth`, key `client-secret` | no. Not used, but must not be empty |
| `GITHUB_ORG` | `global.github.org`, or `lore-platform.lore-api.env.GITHUB_ORG` | no |

The check also asks GitHub about the App's installation:

- `GitHub installation <id> lookup failed with <status>` means the installation id or the App's private key is wrong, or the cluster cannot reach GitHub.
- `installation account <name> is not GITHUB_ORG <org>` means the installation id belongs to another account than your organization.
- `installation lacks the Members (read) permission` means an owner of the organization has not approved that permission of the App. [GitHub setup](../github-setup.md) says where to approve it.

The check block cannot see these three from the cluster. The upgrade finds them, and stops before any part of Lore is replaced.

The check does not look at the stations token, the gateway token, the floor's signing key, or `LORE_CI_IDENTITY_TOKENS`.

## Roll back

Read [Roll back from the GitHub-decides-access release](README.md#roll-back-from-the-github-decides-access-release) in full before you roll back.

**Let running agents finish first, as before the upgrade.** Roll back when the **Assembly runs** page shows no run as running and none as queued. An agent that 2.1.0 started presents a token made for its run, and 1.3.0 accepts only its one fixed token. A run in progress across the rollback loses its access to Lore's context and most likely fails. Start it again afterwards. To keep a new run from starting meanwhile, switch off the loops of each repository first, as in [Let running agents finish](#let-running-agents-finish). We read this from the code and did not try it.

In short, with Helm:

1. **Only with Utopia: open the stored push keys first.** 1.3.0 cannot read the keys 2.1.0 has encrypted. Set `LORE_UTOPIA_PUSH_KEYS_PLAIN: "1"` under `lore-platform.lore-api.env`, upgrade with it, and wait for the line `[utopia] opened N stored push keys back to plain text` in the log of `lore-api`. An install without Utopia skips this. It was not run.
2. **Run the rollback job.** Upgrade the release you run, with your values and one more setting:

   ```bash
   helm upgrade lore oci://ghcr.io/re-cinq/charts/lore-install --version 2.1.0 \
     -n lore-floor -f my-values.yaml --set lore-platform.lore-api.rollbackCleanup.enabled=true \
     --wait --timeout 15m
   ```

   It runs the job `lore-api-rollback-cleanup` in `lore-api`, leaves `lore-api` stopped, ends every session, and revokes every token made since the upgrade. In the run it took under two minutes. If the command fails, the job failed: read `kubectl -n lore-api logs job/lore-api-rollback-cleanup`, fix what it names, and run the same command again. Do not go on after a failure.

3. **Install 1.3.0** with the values file you ran 1.3.0 with, without the setting. Do not use the file as you changed it for 2.1.0: 1.3.0 reads the organization only from `lore-platform.lore-api.env.GITHUB_ORG`. `lore-api` starts again. Everyone signs in again.
4. **If a repository was onboarded after the upgrade, or was put through the `ingest-secret-repair` sweep after it, give it the shared token again.** Its CI holds a key that 1.3.0 does not accept, and its Lore workflows fail until this is done. Run the sweep of 1.3.0 once:

   ```bash
   kubectl exec -n lore-stations deploy/lore-stations -- node -e \
     'const q = require("node:http").request("http://localhost:8080/api/stations/ingest-secret-repair", {method: "POST", headers: {authorization: "Bearer " + process.env.LORE_INGEST_TOKEN}}, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => console.log(r.statusCode, b)); }); q.end();'
   ```

   The rollback is done only when it answers `200` with `0 failed`. In the run no repository had such a key, and this step was not run.

What a rollback does not undo:

- The changes to the databases.
- A repository that has moved off the shared token. Roll back to 1.3.0 only while no repository has moved.
- The Secrets 2.1.0 added: `lore-station-token`, `lore-api-station-token` and `lore-gateway-token` stay, and 1.3.0 does not read them. With Helm, the chart of 1.3.0 writes `github-app-credentials` and `floor-api` again without the two keys 2.1.0 added. With your own Secrets the two keys stay.

Under Argo CD the rollback was run on 2026-12-01, with Secrets we created ourselves, without Utopia, with no repository onboarded or moved and no agent run in progress. The databases chart stayed at 2.1.0. Let running agents finish first here too. These are the same four steps. Steps 2 and 3 were followed as written. Steps 1 and 4 were not run, because the install had no Utopia and no repository:

1. Only with Utopia: add `LORE_UTOPIA_PUSH_KEYS_PLAIN: "1"` under `lore-platform.lore-api.env` in the application's values, sync, and wait for the line `[utopia] opened N stored push keys back to plain text`.
2. Add `lore-platform.lore-api.rollbackCleanup.enabled: true` to the application's values and sync. Wait until the job `lore-api-rollback-cleanup` has completed. Do not go on if it failed.
3. In one change, set `targetRevision` back to `1.3.0` and put back the values you ran 1.3.0 with: without the two settings above, and with the organization under `lore-platform.lore-api.env.GITHUB_ORG`. Sync, and check that `lore-api` runs and that you can sign in.
4. Run the sweep of step 4 above when a repository was onboarded or repaired after the upgrade.

What was measured:

- **Step 2.** The job `lore-api-rollback-cleanup` appeared about 20 seconds after the change and had succeeded about 65 seconds later. After it, `lore-api` had no pod and was meant to have none. The MCP gateway, the stations, the floor and the web UI still ran on 2.1.0.
- **Argo CD said `Synced` and `Healthy`, with `successfully synced (no more tasks)`, while Lore's API was stopped.** `Healthy` on the Argo CD screen at this point does not mean that Lore answers. The job is removed after it succeeds, so look at it while it runs, or take the stopped API as the sign that it ran.
- **Step 3.** About two minutes after the change the application was `Synced` and `Healthy` on 1.3.0. Lore's API, the MCP gateway, the stations and the web UI ran their 1.3.0 images, and the floor its chart 0.5.6. `/healthz` answered 200. Lore's API accepted the shared token again: a call with it answered 200. The log of `lore-api` had no error, the log of the stations had no refused call, and the stations' scheduled work ran.
- **Secrets.** Every Secret that was compared held the same value before the rollback, after it, and after a second sync: `lore-ingest-token`, `lore-mcp-auth-token`, `github-app-credentials`, `floor-api`, `lore-user-token-key`, and the three Secrets 2.1.0 added. With your own Secrets, the two keys 2.1.0 added to `github-app-credentials` and `floor-api` stay as well.
- **A second sync of 1.3.0 changed nothing.**
- **Time without Lore's API.** It is down from the sync of step 2 until the sync of step 3 has finished. The two steps took under four minutes together. In the run it was down for about twelve minutes, because we waited between the steps.

Not measured in that run: that sessions were ended and tokens revoked (the install had none at that moment), signing in through the browser afterwards, Utopia, a repository onboarded after the upgrade, and an agent run.

If the chart writes your Secrets under Argo CD, the values of step 3 must still set every secret value, with the values the cluster holds now. A value left empty gets a new value at the sync. That includes `secrets.ingestToken`, and `secrets.mcpAuthToken`, which 1.3.0 reads again.

Take `secrets.mcpAuthToken` from the key `token` of the Secret `lore-mcp-auth-token` in `lore-api`, when that Secret is still there. It is the token alone. The entry `lore-mcp-auth` of the Secret `agent-secrets` is not the same text: it is the word `Bearer`, a space, and then the token. If only that entry is left, use what follows `Bearer` and the space. An agent is refused when the two do not fit. This variant was not run.

## Things you may see

- **`/healthz` answers `{"status":"degraded"}` with status 200.** The install has no embeddings key, so search uses keywords only. It is not an upgrade problem. 2.1.0 answers this way. A later release answers `ok` for the same install. The install pages say how to add an embeddings key.
- **A certificate is not issued after several reinstalls.** Let's Encrypt issues at most five certificates a week for the same set of host names. An install that is removed and installed again several times in a week on the same host names stops getting certificates until the week has passed.
- **One of the two certificates for the UI host is not issued at first.** The chart asks for two certificates for the UI host at the same moment, `lore-ui-tls` and `lore-ui-live-tls`, and the issuer sometimes refuses one of them. The site is served with the other one. cert-manager asks again later.
- **`[github-app] App has no webhook URL configured` in the log of `lore-api`.** Do [Switch on the webhook of the GitHub App](#switch-on-the-webhook-of-the-github-app).

One install can serve several GitHub organizations from 2.1.0. That is a change you make after this upgrade, and it has pages of its own.

## What changes between 1.3.0 and 2.1.0

The requirements at the top of this page are what you act on. This table is the reference behind them: what is different in the published charts of the two releases.

| What | In 1.3.0 | In 2.1.0 |
| ---- | -------- | -------- |
| The shared token `LORE_INGEST_TOKEN` | `lore-api` and the MCP gateway read the Secret `lore-ingest-token` by default | no part of Lore reads it unless your values name it |
| Secret `lore-station-token` (`lore-stations`) and `lore-api-station-token` (`lore-api`), key `token` | not there. The stations presented the shared token | the stations present this token |
| Secret `lore-gateway-token` (`lore-api`), key `token` | not there | the MCP gateway presents it |
| Key `webhook-secret` in the Secret `github-app-credentials` (`lore-api`) | not there | the check before the upgrade fails without it |
| Key `gatewaySigningKey` in the Secret `floor-api` (`lore-floor`) | not there | the floor signs each agent visit's gateway token with it |
| Keys `client-id` and `client-secret` in the Secret `github-app-credentials` | optional | required |
| `LORE_CI_IDENTITY_TOKENS` on GitHub Enterprise | not there | `lore-api` does not start until it is `"true"` or `"false"` |
| Secret `lore-mcp-auth-token` and the values `secrets.mcpAuthToken` and `lore-platform.lore-mcp-gateway.mcpAuthTokenSecret` | the gateway's fixed token for agents | no longer read. The Secret stays in the cluster. Delete it when you are sure |
| Two jobs before every upgrade, in `lore-api` | not there | `lore-api-upgrade-check` and `lore-api-upgrade-cleanup` |
| The webhook of the GitHub App | off | on, at `https://<api host>/api/webhook/github-app` |
| Where the organization is set | `lore-platform.lore-api.env.GITHUB_ORG` | `global.github.org`, which reaches `lore-api` and the stations |
| Default store for context | Utopia, also on an install without Utopia, which then answered an empty context | Utopia where it is configured, else Lore's own store |
| A repository's CI credential | the shared token in its `LORE_INGEST_TOKEN` secret | a credential of its own, once you move it |
| The separate OAuth app for sign-in | not used for sign-in. Its two entries in the Secret `lore-github-oauth` are required | the same |
| The key that encrypts sign-in tokens | any text | must be 64 hexadecimal characters or 32 bytes in base64, or `lore-api` does not start |
| `LORE_FACT_MODEL` with `LORE_LLM_PROVIDER: openai` | optional | required, or the chart does not render |
| Rollback | a command run by hand | one setting, `lore-platform.lore-api.rollbackCleanup.enabled` |
| Charts inside `lore-install` | floor 0.5.6, Utopia image `0.1.0-re.37` | floor 0.12.0, Utopia image `0.1.0-re.55` |
| Database schema | as 1.3.0 left it | new tables and columns. In the run the table `lore.schema_migrations` went from 190 rows to 214 |

What does not change:

- The `lore-databases` chart renders the same objects in both releases. Its upgrade does not restart the database pods, and they keep their volumes.
- No Secret that exists gets a new value, with Helm and when you create the Secrets yourself. [If the chart writes your Secrets under Argo CD](#if-the-chart-writes-your-secrets-under-argo-cd) has the one exception.
- People who signed in on 1.3.0 stay signed in.

## What this page was checked against

The steps were run on 2026-12-01 on a test cluster, from the published charts of both releases (`oci://ghcr.io/re-cinq/charts`, versions 1.3.0 and 2.1.0). The install served one GitHub organization, without Utopia, with one onboarded repository.

- **With Helm:** install 1.3.0, upgrade to the content of 2.1.0, move the repository off the shared token, withdraw the token, and roll back to 1.3.0.
- **With Argo CD:** deploy 1.3.0 through an application, upgrade the application to 2.1.0, sync a second time, move the repository off the shared token, and withdraw the token. Also an upgrade with only one of the five additions in place, to see what fails, the recovery from it, and a rollback to 1.3.0.

Not run, and marked "not verified", "not run" or "did not try" where this page mentions them:

- an install with Utopia enabled, its backup and its return to the older image included;
- a call of the stations shown as accepted after a recovery. Only the absence of refused calls was seen;
- an upgrade of an install on GitHub Enterprise (`GITHUB_HOST` set). Only the refusal of 2.1.0 to start without the CI setting was measured;
- an install whose GitHub App had no sign-in client;
- an install for several organizations;
- an agent run started after the upgrade, or in progress during it (the repository's CI was run after it, an agent was not);
- an install with a sign-in key in another form than the chart's own;
- an install on an OpenAI-compatible service without a model name;
- under Argo CD, the first and the last step of the rollback, and signing in after it;
- an Argo CD application whose values carry the secrets;
- the commands that create the five additions, against a cluster;
- the block that checks all requirements, against a cluster where a requirement is not met;
- Helm 3. The runs used Helm 4.3.2. The charts support Helm 3.10 and newer.
