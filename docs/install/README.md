# Install Lore

Lore is installed with two Helm charts on one Kubernetes cluster, and every image it pulls is public.

- Lore: the API, the web UI, the stations that do the deterministic steps, and the MCP gateway that agent pods call.
- The floor and the agent subsystem: the engine that runs each agent in its own pod.
- Dgraph, a graph store for memory and traces.
- Two PostgreSQL databases, run by CloudNativePG from the `lore-databases` chart, or your own.
- Utopia, a knowledge graph of your specs and ADRs. It is optional and off by default. Without it, agents and developers get their context from Lore's own store. With it, context is read from Utopia unless a repository's settings name another store.

GitHub is the one mandatory external service: a GitHub App on your organization ([GitHub setup](../github-setup.md)). Besides GitHub you bring a model endpoint (Anthropic, Vertex AI or Microsoft Foundry). Any ingress controller works.

## Words these pages use

| Word | Meaning |
| ---- | ------- |
| assembly line | the steps a piece of work goes through, for example from a ticket to a merged pull request |
| station | one step of an assembly line. An agent does some steps; the stations service does the fixed, scripted ones |
| the floor | the service that runs assembly lines and starts each agent in its own pod. It runs in the namespace `lore-floor` |
| agent subsystem | the controller the floor uses to create agent pods. It is installed with the floor |
| MCP gateway | the address agent pods call to read and write Lore's context. MCP is the protocol coding agents use to call tools |
| courier jobs | Kubernetes CronJobs named `lore-stations-courier-*`. Each one sends a single HTTP request to the stations service at its scheduled time, and the stations service does the work. Every hour one deletes expired memories. Once a day the others remove low-value memories, summarize the week's facts into patterns, and fetch model and cloud costs for the Spend page |
| pack | a git repository of yours with your own agents and assembly lines ([pack layout reference](https://re-cinq.github.io/lore/packs/layout/)). Optional |

Pick your case:

- [Azure AKS](aks.md), with Microsoft Foundry and Traefik.
- [Google GKE](gke.md), with Vertex AI or Anthropic and Traefik.
- [One machine with kind](local.md), for a trial. It is also the smallest install: GitHub, one model key and nothing else, which is what you get from either cloud page when you skip its Utopia section.

To have Flux install the charts instead of running `helm` yourself, follow [Install Lore with Flux](flux.md) beside your cluster's page.

The values you can set are in [`deploy/install`](../../deploy/install/README.md), including the table of Secrets you can create yourself.

## Size Utopia's database

Utopia keeps its knowledge graph in a PostgreSQL database of its own. The chart's defaults are an 80Gi volume, 2 CPU requested with a limit of 4, and 8Gi of memory. They fit a small install: a few repositories, and test reports that cover small repositories.

Coverage uploads of large repositories are what makes the database work hard. Every upload turns into many jobs, and Utopia's workers wait on the database's CPU. On a cluster with many repositories that send coverage on every merge, the database sat at 4 of its 4 CPU and the job queue grew. With 7 CPU requested, a limit of 8 and 16Gi of memory, the same database finished 13,779 jobs per 10 minutes instead of 4,887, almost three times as many, on a 250Gi volume.

A rule of thumb:

- A small install keeps the chart's defaults.
- An install that uploads coverage of large repositories gives the database 8 CPU, 16Gi of memory and a larger volume. A request of 7 CPU needs a node of about 8 CPU that holds the database almost alone. Set them in your values file:

```yaml
utopia:
  database:
    size: 250Gi
    resources:
      requests: { cpu: "7", memory: 16Gi }
      limits: { cpu: "8", memory: 16Gi }
```

You need more when the database's CPU stays at its limit (`kubectl top pod -n <utopia namespace>`), or when Utopia's job queue keeps growing and does not empty between uploads. Watch the volume too: when it passes 80%, grow it. A volume grows in place on most storage classes, but it never shrinks. Changing the CPU or memory restarts the database, which is away for about a minute.

## The loop never picks a ticket

Open the repository's Loops tab. A loop that is on but starts nothing says why under its name. "The repository's onboarding pull request has not merged" means Lore has not seen onboarding finish:

- If onboarding failed, the tab shows the reason and a button that runs it again.
- If you merged the onboarding pull request yourself, from a `lore/onboard/` branch, wait a minute: Lore finds it and marks the repository onboarded.
- If you set the repository up by hand with no onboarding pull request, an admin marks it onboarded from its Settings page ("This repository is onboarded").

## Packs: Lore first, then the pack

With a client pack, upgrade Lore first and pull newer lines into the pack after. A pack whose `lore-pack.yaml` asks for a newer release than the one running has its lines refused, and the Settings page's Pack card lists them with both versions ([pack layout reference](https://re-cinq.github.io/lore/packs/layout/#the-lore-release-a-pack-is-written-for)).

## Upgrade to the GitHub-decides-access release

Coming from release 1.3.0, follow [Upgrade from 1.3.0 to 2.3.0](upgrade-1.3.0-to-2.3.0.md), with Argo CD or with Helm. Coming from release 2.4.1, follow [Upgrade from 2.4.1 to 2.6.0](upgrade-2.4.1-to-2.6.0.md). [Upgrades](upgrades.md) lists the upgrade guides. This section is the reference they point to.

Upgrade in this order.

1. **Protect `lore-floor` if the install was made with Helm 4.** The install command of the earlier guides used `--create-namespace`, and Helm 4 then strips the namespace's protection. The `lore-databases` upgrade refuses to run on such a namespace: it stops with `upgrade stopped to protect lore-floor` and changes nothing. Run the two commands under [namespace safety on upgrade](../../deploy/install/README.md#namespace-safety-on-upgrade), then go on. Running them on a namespace that is already protected does no harm.
2. **Upgrade `lore-databases`.** The databases are not restarted and keep their volumes.
3. **Decide about the shared token.** While any caller still presents it, add the two names described under "Withdrawing the shared token" below to your values. Without them this upgrade withdraws the token.
4. **Upgrade `lore-install`** with the upgrade command of your cluster's page.

The upgrade runs two jobs in the namespace `lore-api` before it replaces anything. You run neither by hand.

- `lore-api-upgrade-check` asks GitHub about the App's installation and its permissions. When something is missing it fails, and the upgrade stops before any change. From release 2.2.0 it also reads every Secret the new release cannot start without, in each namespace, and names each missing Secret and key in one run ([what an upgrade checks first](../../deploy/install/README.md#what-an-upgrade-checks-first)).
- `lore-api-upgrade-cleanup` runs the cleanup command of the new release (`node dist/work/auth/upgrade-cleanup-cli.js`). It scales the `lore-api` Deployment to zero and waits until no `lore-api` pod is running, as the rollback below does. Then it ends every session and every token minted through Lore that is not bound to a GitHub identity. It runs once: a later upgrade skips it.

A job that succeeded is removed. A job that failed stays, so read why with `kubectl -n lore-api logs job/<job name>`, fix the cause and upgrade again. Do not go on after a failed upgrade as if it had finished.

Sessions made on release 1.3.0 are bound to a GitHub identity, so people stay signed in through the upgrade. Sessions and tokens from before that end, and their owners sign in or mint again.

Releases up to 2.1.0 ask for `secrets.githubOAuth` (Secret `lore-github-oauth`), left from a separate OAuth App that nothing reads any more. From release 2.2.0 on neither the chart nor lore-api asks for it. Keep the Secret, with any non-empty text in both entries, while you might roll back to release 2.1.0 or older; the OAuth App itself can be deleted on GitHub ([GitHub setup](../github-setup.md)).

### Check after the upgrade

**Stored Utopia push keys are encrypted.** About two minutes after `lore-api` starts, it encrypts the push keys of its Utopia sources with the key in the Secret `lore-user-token-key` and logs `[utopia] sealed N stored push keys at rest`. If that step fails, it logs why and tries again at the next start. The wait lets the pod a rolling update replaces stop first; set `LORE_UTOPIA_SEAL_DELAY_SECONDS` under `lore-platform.lore-api.env` to change it (default 120).

The default fits one `lore-api` replica. With more replicas, or pods that take long to become ready, set `LORE_UTOPIA_SEAL_DELAY_SECONDS` to more than the time from the first new pod starting until the last old pod has stopped: the time until the last new pod is ready, plus the old pods' termination grace of 55 seconds, plus a margin. For example, three replicas that each take 40 seconds to become ready need more than 3 × 40 + 55 = 175 seconds, so set 240. The same wait applies when you set `LORE_UTOPIA_PUSH_KEYS_PLAIN`.

`lore-api` does not start when the key in `lore-user-token-key` does not decode to 32 bytes (64 hexadecimal characters, as `openssl rand -hex 32` prints, or 32 bytes in base64); its log names `LORE_USER_TOKEN_ENCRYPTION_KEY`. The key the chart generates has this form.

Do not change the key in `lore-user-token-key` while push keys are encrypted with it: `lore-api` can no longer open them, and pushes to Utopia fail. To change the key, first set `LORE_UTOPIA_PUSH_KEYS_PLAIN: "1"` under `lore-platform.lore-api.env`, wait for the log line `[utopia] opened N stored push keys back to plain text`, change the key, then remove the setting. If you set the key as `secrets.userTokenEncryptionKey` in your values, change it there: that value wins over the Secret on every `helm upgrade`. The same key encrypts the stored GitHub tokens, which that setting does not open, so everyone signs in again after the change.

**Each repository gets a CI credential of its own.** Onboarding no longer gives a repository the deployment's shared token. What it gets depends on the CI mode of the install, which "Move repositories off the shared token" below explains: with identity tokens, the default on github.com, its workflow asks GitHub for a token on every run and no secret is stored; with a key per repository, onboarding writes that key into the repository's `LORE_INGEST_TOKEN` secret. Repositories onboarded before the upgrade keep the shared token, which still works while you keep it.

The `ingest-secret-repair` sweep is not the way to move those repositories. Use the section below. What the sweep does depends on the mode:

- **Identity tokens.** It sets the repository variable `LORE_INGEST_URL` and nothing else. It writes no key, revokes none, and leaves the repository's CI authentication and the `LORE_CI_AUTH` variable as they are. It answers `ingest secret repair: N repositories had LORE_INGEST_URL set, their CI authentication left as it is: this install uses GitHub identity tokens, so no key is written; workflows move through the reconciliation job; M failed`.
- **A key per repository.** It writes a new key into `LORE_INGEST_TOKEN` and answers `ingest secret repair: N repaired, M failed`. It revokes no key: the repository's earlier keys stay accepted until its CI has used the new one, as "A replaced key stays accepted until the new one is used" below describes. When writing the secret fails, nothing was revoked, so the repository's CI goes on with the key its secret holds; the failure says that GitHub may or may not have stored the new key and that the repository's next CI run shows which key it sends. It also records this mode on every repository it goes through, after which `lore-api` does not start with the other mode, so choose the mode before you run it.

In both modes it writes `lore-platform.lore-stations.ingestUrl` into each repository's `LORE_INGEST_URL` variable, so check that value first. It answers only once it has gone through every repository, and its log names each repository that failed. The command below waits for that answer however long it takes. The workflow files stay as they are.

```bash
kubectl exec -n lore-stations deploy/lore-stations -- node -e \
  'const q = require("node:http").request("http://localhost:8080/api/stations/ingest-secret-repair", {method: "POST", headers: {authorization: "Bearer " + process.env.LORE_STATION_TOKEN}}, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => console.log(r.statusCode, b)); }); q.end();'
```

The stations ask `lore-api` for each key, so they need `LORE_API_URL` (`lore-api`'s in-cluster address) under `lore-platform.lore-stations.env` and a station token that `lore-api` accepts. The stations chart defaults `LORE_API_URL` to `http://lore-api.lore-api.svc.cluster.local:3000`, and the stations refuse to start without it when a floor is configured. Keep that line if you replace `lore-platform.lore-stations.env`.

**A replaced key stays accepted until the new one is used.** Onboarding, **Update setup**, the reconciliation job and the `ingest-secret-repair` sweep each write a new key into a repository's `LORE_INGEST_TOKEN` secret. `lore-api` revokes nothing when it mints that key, because the write to GitHub can fail after the mint and GitHub cannot be asked what a secret holds. The first request the repository's CI makes with a newer key revokes the older ones, each once it was minted more than 24 hours ago and has gone 24 hours without a request. So after a replacement the old key works until the new one is used, and for up to a day longer when it was minted or used within the last day. A key whose write failed, and every key of a repository whose CI never runs, stays accepted until a later key of that repository is used; nothing but the repository's secret ever held its text.

- **This needs the stations' own token.** `lore-api` tells the stations from other callers by `LORE_STATION_TOKEN`, which the install chart sets up (`lore-station-token` for the stations, `lore-api-station-token` for `lore-api`). Where the stations present the shared token instead, because `stationTokenSecret` names `lore-ingest-token` or no station token is set, each new key revokes every earlier key of the repository at once, as before this release, and `lore-api` logs `[ci-token] <repository>: a CI token was minted on the shared install token`.
- **A key you ask for yourself** on `POST /api/repos/{owner}/{repo}/ci-token`, with your session or a token of your own, revokes at once the earlier keys people asked for, and none that a repository's secret may hold: no key the stations asked for, no key minted with the shared token, and no key from before this release. Using it revokes nothing.
- **A key that leaked must be revoked by hand.** Find it in `GET /api/tokens` by its name, `ci:<owner>/<repository>`, and its `created_at`, and revoke it with `POST /api/tokens` and the body `{"action": "revoke", "token_id": "<id>"}`. Both need an admin token. Then run **Update setup** for the repository if the secret held that key.
- With identity tokens none of this applies: no secret is written, and every key minted there revokes the earlier ones at once.

A repository's own key may call only `POST /api/ingest`, `POST /api/repos/{owner}/{repo}/ingest`, `GET /api/repos/{owner}/{repo}/ingest-state`, `POST /api/repos/{owner}/{repo}/impact`, `GET /api/repos/{owner}/{repo}/impact/base`, `POST /api/spec-links/parse` and `POST /api/repos/{owner}/{repo}/trace/tests-covering`. A workflow of your own that calls another route with `LORE_INGEST_TOKEN`, such as `/api/onboard`, gets `403` afterwards; give it a token of its own first.

**Ingest needs an onboarded repository.** `lore-api` answers ingest for a repository it has not onboarded with `404` and the code `repo_not_onboarded`, and `lore-code-trace` stops with a message that names the repository. Onboard such a repository before its CI ingests again.

**The floor's git credentials are refused through a proxy.** `lore-api` answers `404` to a git-credential request that carries `X-Forwarded-For`, `X-Real-IP` or `Forwarded`, the headers an ingress controller or load balancer adds. Keep `floor.api.gitCredentialUrl` at `lore-api`'s in-cluster address, as in `values.yaml`; if you pointed it at a public host, agent runs can no longer clone. The check reads headers, not where a request comes from, so do not publish the route through a proxy that leaves them out.

**New Utopia bases are restricted.** Lore creates the bases it mirrors repositories into as `restricted`: only their members and Utopia's system admins can read them. Bases an earlier release created stay as they are. When `lore-api` has its Utopia token and workspace set, it logs a `[utopia]` line at start for each base that is open or that its token cannot see; without them it checks nothing, so look at the bases in Utopia. To restrict the bases an earlier release created, in place and with their content, follow "Restrict existing bases" on the [AKS](aks.md) or [GKE](gke.md) page: everyone who must keep reading a base, and the Lore person, has to be on its member list first, and a workspace's default base stays open. What each `[utopia]` line means is in the same section.

### Move repositories off the shared token

A repository onboarded by a release before 2.0.0 holds the shared token in its `LORE_INGEST_TOKEN` secret, and its webhook is signed with the install's one webhook secret. Lore moves each repository to credentials of its own, but only after you switch that on.

The job that moves them also keeps each repository's `lore-ingest.yml` current, and that part needs no switch: from release 2.6.0 it opens a pull request, "Update Lore workflows", in every onboarded repository whose file is missing or older than the release's, while the moves are off too. It moves nothing with it. Read [Repositories whose default branch is not `main`](upgrades.md#repositories-whose-default-branch-is-not-main).

1. **Keep the shared token through the upgrade.** Add the two names described under "Withdrawing the shared token" below. CI in every repository keeps working as before.
2. **Choose the CI mode, once.** Set it under `lore-platform.lore-api.env`.
   - `LORE_CI_IDENTITY_TOKENS: "true"`, identity tokens: a workflow asks GitHub for a token on every run, and no secret is stored in the repository. Left empty, this is the mode on github.com.
   - `LORE_CI_IDENTITY_TOKENS: "false"`, a key per repository: Lore writes the repository's own key into its `LORE_INGEST_TOKEN` secret.
   - With `GITHUB_HOST` set, `lore-api` does not start until the setting is `"true"` or `"false"`.
   - The mode is recorded on each repository when it is onboarded or moved, and, with a key per repository, when it is put through the `ingest-secret-repair` sweep. From then on `lore-api` does not start with the other mode, and its log names the setting and one such repository.
3. **Switch the moves on.** Set `lore-platform.lore-api.env.LORE_REPOSITORY_MOVES: "true"` and upgrade. Only the exact value `true` counts. Read the warning under this list first.
4. **The reconciliation job moves each repository.** It runs every hour at minute 17. For each onboarded repository it:
   - gives the webhook a signing secret of its own. `webhook_moved` turns true once a delivery signed with it has arrived, so GitHub must reach the API host;
   - sets the repository variable `LORE_CI_AUTH` to the mode;
   - with identity tokens, opens one pull request, "Move Lore workflows onto GitHub identity tokens", from the branch `lore/identity-token-workflow`. It holds every Lore workflow that still reads the `LORE_INGEST_TOKEN` secret on the default branch: `lore-ingest.yml` and `lore-trace-impact.yml` are replaced by Lore's current form of them, and in `lore-tests.yml` only the lines that authenticate change;
   - with a key per repository, writes the key into `LORE_INGEST_TOKEN`. No identity-token pull request is opened. A `lore-ingest.yml` that is missing or older than this release's gets the pull request "Update Lore workflows" from the same branch, which leaves the workflow reading the repository's secret.

   To run it at once, without waiting for the hour:

   ```bash
   kubectl exec -n lore-stations deploy/lore-stations -- node -e \
     'const q = require("node:http").request("http://localhost:8080/api/stations/reconcile-repos", {method: "POST", headers: {authorization: "Bearer " + process.env.LORE_STATION_TOKEN}}, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => console.log(r.statusCode, b)); }); q.end();'
   ```

   It answers `repository moves: N moved, N pending, N failed`, with the repositories named. While the moves are off it moves nothing and answers `repository moves are off`, and it still opens the workflow update pull requests, which the answer then names after `workflow updates:`. A step that failed is tried again on the next run.

5. **With identity tokens, merge the pull request in each repository.** Nothing merges it for you. The run after the merge records the repository as moved.
6. **Read the move report**, `GET /api/admin/repository-moves`, with an admin token. A repository has moved when:
   - with identity tokens, `webhook_moved` and `workflow_moved` are true. `token_moved` stays false in this mode;
   - with a key per repository, `webhook_moved` and `token_moved` are true. `workflow_moved` stays false in this mode. `token_moved` turns true when `lore-api` mints the repository's key, before GitHub has stored it, so it can be true for a repository whose secret write failed; the job's answer names the repositories that failed, and such a repository's CI goes on with the key its secret holds;
   - `last_error` is empty, and `last_shared_token_use_at` is older than the move.
7. **Withdraw the shared token**, as "To withdraw the token" below describes.
8. **With identity tokens, the job then deletes the leftover secret.** Its next run removes `LORE_INGEST_TOKEN` from each repository, where it opens nothing any more.

**Switching the moves on is one-way for a rollback.** A release before 2.0.0 does not know a repository's own webhook secret, so it refuses every delivery from a repository that has moved. Set `LORE_REPOSITORY_MOVES` only when you no longer intend to roll back to a release before 2.0.0.

**With identity tokens, two addresses must be the same.** A workflow asks GitHub for a token made out to the repository variable `LORE_INGEST_URL`, which Lore writes from `lore-platform.lore-stations.ingestUrl`. `lore-api` accepts only a token made out to its own `LORE_API_URL`, set under `lore-platform.lore-api.env`. Where the two differ, every run is refused with `401`.

**What the pull request changes, and when to look closer.** With identity tokens a repository counts as moved when none of its Lore workflows reads the `LORE_INGEST_TOKEN` secret on its default branch. The job reads the files each run. A repository already recorded as moved loses the record when a workflow reads the secret again, for example after an older release rewrote it, and gets a new pull request.

- `lore-ingest.yml` and `lore-trace-impact.yml` are replaced whole by Lore's current form. If you changed these two files in a repository (paths, pinned versions, inputs, steps of your own), compare the pull request with your file before merging and carry your changes over.
- `lore-tests.yml` was written for the repository's own toolchain, so Lore changes only its authentication: the step that runs `lore-code-trace` gets `LORE_CI_AUTH: identity` in place of the secret, and `id-token: write` is granted. A file Lore does not recognise is left as it is; the repository then shows as failed in the move report, and its `last_error` names the file and the lines to change by hand.
- The report step of `lore-tests.yml` keeps its soft fail, so a Lore outage does not fail the repository's CI. A report Lore refuses for another reason shows as a warning on the run.

**Before you withdraw the shared token, check where each repository stands.** Read `GET /api/admin/repository-moves` first (an admin token is required): it is the evidence. It lists every onboarded repository by its GitHub numeric id with its current name, whether its webhook, workflows and CI token have moved (`webhook_moved`, `workflow_moved`, `token_moved`), the time of its last request made with the shared token (`last_shared_token_use_at`), and the error of the last step that failed for it (`last_error`). Which flags turn true depends on the CI mode; the list above says which. A repository whose flags for its mode are `false`, or with a recent use or an error, has not finished moving.

**The readiness check is advice. It does not block an upgrade or the withdrawal.** `GET /api/shared-token/readiness` reports `ready: true` when nobody has used the shared token for the quiet period, which is 30 days. Its answer names the period it counts (`quiet_days`), when the period ends (`ready_at`) and the last use (`last_use_at`).

- To count a shorter or longer period, set `LORE_SHARED_TOKEN_QUIET_DAYS` under `lore-platform.lore-api.env` to a whole number of days, 1 or more. `lore-api` does not start with any other value.
- Every request made with the shared token starts the period again. Asking the readiness check itself does not, also when you ask with the shared token.
- The period also starts again when `lore-api` starts after it was down for more than 15 minutes.
- You may withdraw the token before the check reports `ready: true`, once the move report shows every repository moved, with no recent use and no error. A caller that still presents the token is refused from then on.

**Withdrawing the shared token is a change to your values, and this release does not make it for you on a cluster that still names the token.** The charts no longer name the shared token's Secret by default: `lore-api` and the MCP gateway get `LORE_INGEST_TOKEN` only when `lore-platform.lore-api.ingestTokenSecret.name` and `lore-platform.lore-mcp-gateway.ingestTokenSecret.name` name it, and the `lore-install` chart writes the `lore-ingest-token` Secret only when `secrets.ingestToken` is set. An install made by an earlier release relied on those defaults, so before you upgrade it, while any caller still presents the shared token, add both names to your values with the value `lore-ingest-token`. The Secret an earlier release generated stays in the cluster through the upgrade. Without the two names the upgrade is the withdrawal: repositories whose CI still holds the shared token, and agent pods that present the gateway's static `lore-mcp-auth` bearer, are refused from then on.

**After the withdrawal, Lore removes the secret it left in each repository.** On an install that uses identity tokens, the hourly reconciliation job deletes each repository's `LORE_INGEST_TOKEN` Actions secret, which opens nothing by then, and `GET /api/shared-token/readiness` answers `withdrawn: true`. The job runs only while `LORE_REPOSITORY_MOVES` is `true`, so leave it set. A deletion GitHub refuses shows as that repository's `last_error` in the move report, starting with `secret:`, and is tried again on the next run. On an install with a key per repository the secret holds that key and stays.

To withdraw the token:

1. Ask `GET /api/admin/repository-moves` and `GET /api/shared-token/readiness` with an admin token. Go on when every repository has moved, as "Move repositories off the shared token" above describes, and the readiness check reports `ready: true`, or when you have decided from the move report that no caller still needs the token.
2. Mint yourself a token that is stored in the database, or check that you hold one, because the shared token is about to stop working for you too.
3. Remove every name of the Secret `lore-ingest-token` from your values (`lore-platform.lore-api.ingestTokenSecret.name`, `lore-platform.lore-mcp-gateway.ingestTokenSecret.name`, and `stationTokenSecret` or `mcpAuthTokenSecret` where either names it), leave `secrets.ingestToken` empty, and upgrade.

After the upgrade no workload holds the shared token, and `lore-api` accepts no token from its environment but the stations token and the gateway's own token (`lore-gateway-token`, which the MCP gateway presents for its skill catalogue read and its version report, and which `lore-api` accepts on those two routes only). The Secret itself is left in the cluster; delete it once you are sure.

**To get back in when no admin token is left, mint an emergency token from inside the cluster:**

```bash
kubectl exec -n lore-api deploy/lore-api -- node dist/work/tokens/mint-emergency-token.js --operator <your name> --hours 2
```

It prints an admin token that names you as its maker. Without `--hours` it expires four hours after minting, and the command mints none without an expiry.

## Roll back from the GitHub-decides-access release

The rollback step is a job of the release you upgraded to, so run it before you install the older release. It scales the `lore-api` Deployment to zero and waits until no `lore-api` pod is running. Only then does it end every session, revoke every token minted since the upgrade, and delete every stored GitHub token. If a pod is still running when the wait ends, it fails and changes nothing.

A release before 2.0.0 does not know a repository's own webhook secret. If you set `LORE_REPOSITORY_MOVES` and repositories have moved, such a release refuses every webhook delivery from them. Roll back to a release before 2.0.0 only while no repository has moved.

The older release cannot read encrypted Utopia push keys, and the rollback job stops `lore-api`, so open them first: set `LORE_UTOPIA_PUSH_KEYS_PLAIN: "1"` under `lore-platform.lore-api.env`, upgrade with it, and wait for the log line `[utopia] opened N stored push keys back to plain text`. Then:

1. Upgrade the release you run, at the version it runs and with your values, and set `lore-platform.lore-api.rollbackCleanup.enabled` to `true`:

   ```bash
   helm upgrade lore oci://ghcr.io/re-cinq/charts/lore-install --version <the version you run> \
     -n lore-floor -f my-values.yaml --set lore-platform.lore-api.rollbackCleanup.enabled=true \
     --wait --timeout 15m
   ```

   Before anything else changes, this runs the job `lore-api-rollback-cleanup` in the namespace `lore-api`, with a service account of its own that may scale the Deployment and list its pods. The upgrade check and the upgrade cleanup do not run. `lore-api` stays at zero replicas afterwards, so nobody signs in again before the older release is there.

2. Wait for the upgrade to finish. If it fails, the job failed: read its log with `kubectl -n lore-api logs job/lore-api-rollback-cleanup`, fix the cause (usually a pod that will not stop) and run the same command again. Do not go on after a failure.
3. Only when it has finished, install the older release with `helm upgrade`, without the setting. The older release starts `lore-api` again.

Release 2.0.0 does not have this setting. To roll back from 2.0.0, upgrade to a later 2.x release first and roll back from there, or run the command the job runs yourself, from the `lore-api` image of the release you run: `node dist/work/auth/rollback-cleanup-cli.js`. It needs a service account that may patch `deployments/scale` and list pods in the namespace `lore-api`, and the database settings `lore-api` uses. It scales the Deployment `lore-api` in the namespace `lore-api`; set `LORE_DEPLOYMENT_NAME` or `LORE_NAMESPACE` if yours are named differently.

Everyone signs in again after a rollback, and every token minted since the upgrade stops working. Tokens minted before the upgrade keep working.

That includes the CI keys onboarding or the `ingest-secret-repair` sweep wrote into repositories after the upgrade: their ingest fails until their secret holds a token the older release accepts. Run the older release's `ingest-secret-repair` sweep once, which writes the deployment's token into every onboarded repository again. Its stations take `LORE_INGEST_TOKEN`, and their image has no `curl`:

```bash
kubectl exec -n lore-stations deploy/lore-stations -- node -e \
  'const q = require("node:http").request("http://localhost:8080/api/stations/ingest-secret-repair", {method: "POST", headers: {authorization: "Bearer " + process.env.LORE_INGEST_TOKEN}}, (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => console.log(r.statusCode, b)); }); q.end();'
```

The rollback is done only when it answers `200` with `0 failed`; for a repository it names, fix the cause and run it again.
