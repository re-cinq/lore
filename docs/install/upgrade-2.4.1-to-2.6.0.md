# Upgrade from 2.4.1 to 2.6.0

This guide upgrades a Lore install from release 2.4.1 to release 2.6.0, with Argo CD or with Helm. Coming from 2.5.0 or 2.5.1, follow the same steps.

The upgrade needs no new Secret and no change to your values file. It changes the database schema, and it changes who can do three things in a repository. Read [What changes](#what-changes) before you start, so that you know what your teams will see.

Terms used in this guide: **your values file** is the file of settings Lore was installed with. Under Argo CD it is the values of the application. **A key per repository** is an install with `LORE_CI_IDENTITY_TOKENS: "false"`, where each repository's CI authenticates with a key in its `LORE_INGEST_TOKEN` secret.

## What changes

| Before, on 2.4.1 | After, on 2.6.0 |
| ---------------- | --------------- |
| After an upgrade, an administrator of each repository ran **Update setup** to get the new `lore-ingest.yml`. | Lore opens a pull request, "Update Lore workflows", in each repository whose workflow is out of date. A person with write access merges it. |
| Onboarding a repository needed an administrator of it. | A person with write access can onboard a repository for the first time. **Update setup** still needs an administrator. |
| With a key per repository, a new key revoked the earlier one at once. A failed write of the secret left the repository's CI refused. | A new key revokes nothing. The older keys are revoked once the repository's CI has used a newer one. |

Each row has a section in [Upgrades](upgrades.md) with the details:

- [Repositories whose default branch is not `main`](upgrades.md#repositories-whose-default-branch-is-not-main) describes the workflow pull requests.
- [A person with write access can onboard a repository](upgrades.md#a-person-with-write-access-can-onboard-a-repository).
- [A repository's CI key is revoked only after a newer one has been used](upgrades.md#a-repositorys-ci-key-is-revoked-only-after-a-newer-one-has-been-used).

The upgrade also brings these, which need nothing from you:

- **A newer floor and a newer Utopia image.** The install chart names both. Their pods are replaced once during the upgrade.
- **New settings, all optional.** `lore-platform.lore-api.knowledgeLayer` names the one store an install reads knowledge from. `OPENAI_API_KEY_HEADER` and, for Utopia, `UTOPIA_CHAT_API_KEY_HEADER` and `UTOPIA_EMBED_API_KEY_HEADER` name the header a gateway takes the model key in: read [Models behind an API gateway](aks.md#models-behind-an-api-gateway). Left unset, each behaves as on 2.4.1.
- **With Utopia, on a large knowledge base: an index you may have to build by hand.** Utopia builds a new index on its evidence table when it starts, and skips the build on a table of more than 5 million rows or 1 GB. It then works as before, without the speed-up. After the upgrade, the first typed recompute of each knowledge base also takes longer once. Read [Utopia's evidence index on a large knowledge base](upgrades.md#utopias-evidence-index-on-a-large-knowledge-base).
- **A note on the size of Utopia's database.** An install that uploads test coverage of large repositories should read [Size Utopia's database](README.md#size-utopias-database).

## Prerequisites

- **A backup of both databases,** `lore-db` and `floor-db` in the namespace `lore-db`. The upgrade changes the database schema, and going back to 2.4.1 does not revert it.
- **Helm 3.10 or newer,** and `kubectl` access to the cluster.
- **A copy of your values file as it is now.** Going back needs it unchanged.
- **No first onboarding during the upgrade.** Ask your teams to onboard no new repository until the upgrade is done. [During the upgrade](#during-the-upgrade) says why.
- **A quiet moment.** The upgrade replaces the floor and the stations service. Prefer a time when the **Assembly runs** page shows no run as running or queued.
- **The GitHub App has Workflows: Read and write.** GitHub refuses the workflow pull requests without it. An App set up as [GitHub setup](../github-setup.md) describes has it.
- **With a key per repository: the stations have a token of their own.** Check it as described next.

### Check the stations' token

This check is for an install with a key per repository. An install on identity tokens can skip it.

The new handling of CI keys applies only when the stations service presents its own token to Lore's API, not the shared token. The install chart sets that up by default. Confirm it on your cluster:

```bash
kubectl -n lore-stations get deployment lore-stations \
  -o jsonpath='{range .spec.template.spec.containers[0].env[?(@.name=="LORE_STATION_TOKEN")]}{.valueFrom.secretKeyRef.name}{"\n"}{end}'
kubectl -n lore-api get deployment lore-api \
  -o jsonpath='{range .spec.template.spec.containers[0].env[?(@.name=="LORE_STATION_TOKEN")]}{.valueFrom.secretKeyRef.name}{"\n"}{end}'
```

The first command prints `lore-station-token` and the second `lore-api-station-token`.

| The commands print | What to do |
| ------------------ | ---------- |
| the two names above | Nothing. |
| `lore-ingest-token` | Your values point `stationTokenSecret` at the shared token. Remove that entry under `lore-platform.lore-stations` and under `lore-platform.lore-api`, so that the chart's own Secrets are used. |
| nothing | Your values set no station token. Remove the override of `stationTokenSecret`, or set it to the names above. If you manage Lore's Secrets yourself (`secrets.create: false`), create both Secrets with the same value first. |

Without this, the upgrade still works, and every new key revokes the earlier ones at once, as on 2.4.1. Lore's API then logs a line that starts with `[ci-token]` and names `LORE_STATION_TOKEN`.

## Changes to the database

The upgrade applies six migrations by itself, before any workload is replaced. Four of them add tables or columns and are not noticed. Two build an index on a table that is in use:

| Migration | What it does | What you notice |
| --------- | ------------ | --------------- |
| `0157_job_runs_name_idx` | Builds an index on `pipeline.job_runs`. | The stations' scheduler waits while the index is built, usually for seconds. |
| `0159_api_tokens_repo_ci_active_idx` | Builds an index on `pipeline.api_tokens`. | Requests that authenticate with a stored token wait while the index is built: web sessions, service tokens and CI keys. |

Each of the two gives up when it cannot get its lock within 10 seconds, or when its build takes longer than 2 minutes. The upgrade then stops before any workload is replaced, and release 2.4.1 keeps serving. See [If the upgrade stops](#if-the-upgrade-stops).

On a large install you can build both indexes by hand before the upgrade, which causes no wait at all. Connect to the database `lore` as its owner and run:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS api_tokens_repo_ci_active_idx ON pipeline.api_tokens (github_repo_id) WHERE kind = 'ci' AND revoked_at IS NULL;
```

The second statement needs the column `github_repo_id`, which release 2.4.1 already has. The migrations find the indexes and leave them alone. If a build is cancelled, it leaves an invalid index behind: the migration stops over it and names the `DROP INDEX CONCURRENTLY` that removes it.

## Upgrade with Argo CD

This procedure is for an application that deploys the published `lore-install` chart, with the databases installed by the `lore-databases` chart.

1. Upgrade the databases chart:

   ```bash
   helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.6.0 -n lore-db
   kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
   ```

2. In the application, set the chart version. Make the change of [Check the stations' token](#check-the-stations-token) in the same commit, if you need one:

   ```yaml
   targetRevision: 2.6.0
   ```

3. Let Argo CD sync, then go to [Verify the upgrade](#verify-the-upgrade).

## Upgrade with Helm

1. On an install created with Helm 4 and `--create-namespace`, restore the protection of the namespace `lore-floor`. The command is safe on every install:

   ```bash
   kubectl annotate namespace lore-floor helm.sh/resource-policy=keep --overwrite
   ```

2. Upgrade the databases chart, then Lore, with your values file:

   ```bash
   helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases --version 2.6.0 -n lore-db
   kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
   helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install --version 2.6.0 \
     -n lore-floor -f my-values.yaml --wait --timeout 15m
   ```

3. Go to [Verify the upgrade](#verify-the-upgrade).

## During the upgrade

While the stations service has not started on the new release, Lore refuses a first onboarding with "an upgrade of Lore is in progress". **Update setup** is not affected.

That refusal ends when the new stations pod has started, which can be a few minutes before the old pod has stopped. A first onboarding that a person with write access starts in those minutes may still be run by the old pod. The old pod does not check who started the onboarding, and it opens the pull request even when the repository's variables or secret could not be set. This is a known limit of this upgrade. To avoid it, start no first onboarding until the old stations pod is gone:

```bash
kubectl -n lore-stations get pods
```

It lists one pod, `Running`.

## Verify the upgrade

```bash
kubectl get pods -A | grep '^lore'
kubectl -n lore-api get deployment lore-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
curl -s https://<api host>/healthz
```

Every pod is `Running` or `Completed`, the image tag is `v2.6.0`, and the last command returns `{"status":"ok"}`. Under Argo CD the application is `Synced` and `Healthy` at revision `2.6.0`.

Then confirm that the stations service runs the new release. With a token of Lore's API:

```bash
curl -s -H "Authorization: Bearer <token>" https://<api host>/api/versions
```

The entry for `stations` lists `capability:write-level-onboarding` among its packages. Until it does, first onboardings are refused.

## If the upgrade stops

The upgrade applies the migrations in a job, `lore-ui-migrate` in the namespace `lore-ui`, before it replaces any workload. When the job fails, nothing else has changed, and release 2.4.1 keeps serving. Read its log:

```bash
kubectl -n lore-ui logs job/lore-ui-migrate
```

| The log says | Resolution |
| ------------ | ---------- |
| a lock could not be taken (`lock timeout`) | Another statement held the table for more than 10 seconds. Sync again, or repeat the `helm upgrade` command. |
| a statement was cancelled (`statement timeout`) | The index build took longer than 2 minutes. Build the index by hand, as [Changes to the database](#changes-to-the-database) describes, then upgrade again. |
| an index `exists but is invalid` | An earlier build by hand was cancelled. Run the `DROP INDEX CONCURRENTLY` the message names, build the index again, then upgrade again. |

A check that runs before the migrations, the job `lore-api-upgrade-check` in the namespace `lore-api`, stops the upgrade when a Secret Lore needs is missing. It names what is missing:

```bash
kubectl -n lore-api logs job/lore-api-upgrade-check
```

## After the upgrade

1. **Merge the workflow pull requests.** Every hour, at minute 17, Lore opens a pull request "Update Lore workflows" in each onboarded repository whose `lore-ingest.yml` is missing or older than this release's. It writes for at most 25 repositories in one run, so a large install takes a few hours. A person with write access to the repository merges it. To get one repository's pull request at once, press **Update workflows** on the repository's overview page.
2. **Check for repositories that got no pull request.** With an admin token, read `GET /api/admin/repository-moves`. A repository whose `last_error` starts with `workflow:` names what held its pull request back. [Repositories whose default branch is not `main`](upgrades.md#repositories-whose-default-branch-is-not-main) lists the causes.
3. **With a key per repository: repair the repositories that were already refused.** A repository whose secret holds a key that release 2.4.1 revoked stays refused after the upgrade. Run **Update setup** for it once, or the `ingest-secret-repair` sweep. From then on a failed write of the secret costs it nothing.
4. **Tell your teams** that a person with write access can now onboard a repository and merge the workflow pull requests. Nobody has to find an administrator for either. If a repository should keep an administrator in control of its CI files, add a CODEOWNERS entry for `.github/workflows/lore-*.yml`.

## Go back to 2.4.1

Going back to 2.4.1 is the same upgrade command, or the same change of `targetRevision`, with version `2.4.1` and your unchanged values file. The rollback job of [Roll back from the GitHub-decides-access release](README.md#roll-back-from-the-github-decides-access-release) is for a release before 2.0.0; do not run it here.

- **The database keeps its new tables, columns and indexes.** Release 2.4.1 does not read them, and they do no harm.
- **Start no first onboarding until every pod runs 2.4.1 again.** While Lore's API still runs the new release and the stations service already runs 2.4.1, a first onboarding of a person with write access is run by a stations service that does not check who started it.
- **Onboarding needs an administrator again,** and the workflow pull requests stop. A pull request "Update Lore workflows" that is still open can be merged or closed.
- **With a key per repository, a new key revokes the earlier ones at once again.** The keys the repositories hold stay valid.
