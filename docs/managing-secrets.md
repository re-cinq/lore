# Managing secrets

Lore's secret material lives in GCP Secret Manager in project `re-cinq-internal`
and nowhere else. The containers are declared in re-cinq/infrastructure
(`projects/internal/secrets.tf`); a person adds the values with `gcloud`; the
umbrella chart's `platform.externalSecrets` list in
[`deploy/clusters/internal-cluster.values.yaml`](../deploy/clusters/internal-cluster.values.yaml)
maps them into Kubernetes Secrets through `ClusterSecretStore/gcp-secret-manager`.
Argo CD applies the chart on every merge to `main`. Run every `gcloud` command
below with `--project re-cinq-internal`.

| I want to... | Where |
|---|---|
| [Change a secret's value](#rotate-a-secret) | `gcloud secrets versions add` |
| [Add a new secret](#add-a-new-secret) | re-cinq/infrastructure, then a value, then the values file |
| [Change a non-secret value](#change-a-non-secret-value) | the values file |

## Rotate a secret

1. **Add the new version.** This is the whole rotation as far as storage goes:

   ```bash
   printf '%s' "$NEW_VALUE" \
     | gcloud secrets versions add lore-anthropic-api-key --project re-cinq-internal --data-file=-
   ```

   Use a file (`--data-file=key.pem`) for multi-line material like the GitHub App
   private key. Never pass a secret on the command line — it lands in shell
   history and in the process table.

2. **Get it into the pods.** ESO refreshes hourly, but a process that read an env
   var at boot keeps the old value until it restarts. The restart set for a
   secret change is:

   | Change | Restart |
   |---|---|
   | Anthropic key | `lore-api`, `lore-stations` |
   | DB password | `lore-api`, `lore-ui`, `lore-stations` |
   | Ingest / internal token | `lore-api`, `lore-stations` |
   | Slack credentials | `lore-api`, `lore-stations` |
   | GitHub OAuth app (UI sign-in) | `lore-api` |
   | GitHub App | `lore-api`, `lore-ui`, `lore-stations` |
   | Utopia write token | `lore-api` |
   | GHCR pull secret | none — read at image-pull time |


   ```bash
   kubectl rollout restart deployment -n lore-api
   ```

3. **Re-sign anything that holds the other half.** A shared secret is two-sided.
   `lore-webhook-secret` must be updated on all repo webhooks in the same
   window, or GitHub signs with the old value and every delivery 401s.

4. **Verify, then revoke.**

   ```bash
   ./scripts/infra/check-secrets.sh
   ```

   Only once that is green should you disable the old version
   (`gcloud secrets versions disable`) and revoke the credential at the provider.
   A new GSM version is not a revocation — the old key still works until you go
   turn it off.

## Add a new secret

1. **The container.** Add its name to `projects/internal/secrets.tf` in
   re-cinq/infrastructure and get that merged and applied.
2. **The value.**

   ```bash
   printf '%s' "$VALUE" \
     | gcloud secrets versions add <name> --project re-cinq-internal --data-file=-
   ```

3. **The mapping.** Add an entry under `platform.externalSecrets` in the values
   file: the Kubernetes Secret `name`, its `namespace`, and `keys`, which maps
   each key in the Secret to a Secret Manager name. One entry per namespace —
   Kubernetes Secrets do not cross namespaces. Then the `secretKeyRef` in the
   service that reads it, in the same PR.

Do them in that order. A `secretKeyRef` whose Secret does not exist yet leaves
the new pod in `CreateContainerConfigError`; old pods keep serving, but the
rollout cannot finish. A reference marked `optional` can go first.

## Change a non-secret value

Hostnames, feature switches, environment variables, resources: edit
`deploy/clusters/internal-cluster.values.yaml` and merge. Argo CD syncs it.
Nothing in that file is secret.

## The Gemini credential (`lore-gemini-api-key`)

Gemini-model agent runs authenticate with a Generative Language API key the
run pod reads as `GEMINI_API_KEY`. The values file maps it into the floor's
`agent-secrets` Secret (the `floor-agent-secrets-lore-mcp` entry). A deployment
without the key refuses gemini recipes cleanly (the reason shows on the /agents
Rollout column) instead of starting pods that cannot call their model.

Create the key IN the GCP project, so usage bills to the project and the key
can be restricted to the one API it is for:

```bash
gcloud services enable generativelanguage.googleapis.com apikeys.googleapis.com
gcloud services api-keys create --display-name="lore-gemini" \
  --api-target=service=generativelanguage.googleapis.com
KEY_NAME=$(gcloud services api-keys list --filter='displayName:lore-gemini' \
  --format='value(name)')
gcloud services api-keys get-key-string "$KEY_NAME" \
  --format='value(keyString)' | tr -d '\n' \
  | gcloud secrets versions add lore-gemini-api-key --data-file=-
```

Then confirm with `check-secrets.sh`. With the
key live, re-save each gemini-model definition on `/agents` — a refusal is
acked past permanently, so the re-save is what emits the catalog event that
makes the sync loop re-render and apply it.

## The lore-reviewer App (`lore-reviewer-app-*`)

The auto-merge loop approves a green, reviewed pull request as a second GitHub App,
**lore-reviewer**, whose only job is to approve: GitHub refuses an approval from the
account that opened a pull request, and Lore's own App opens the implementation
loop's, onboarding's and spec upkeep's. Without it the loop still approves
people's pull requests as Lore's App, and parks Lore's own with "needs the
lore-reviewer App" (specs/protected-branch-merge).

To create it, an org owner opens **GitHub → Organization settings → Developer
settings → GitHub Apps → New GitHub App**, named `lore-reviewer`, with no webhook,
and these repository permissions: Pull requests **read and write**, Contents
**read**, Checks **read**, Metadata **read**. Install it on the organization's
repositories, generate a private key, and note the App id and the installation
id (the number at the end of the installation's settings URL).

The three containers are in re-cinq/infrastructure and the `lore-reviewer-app`
entry is in the values file. Add the values:

```bash
printf '%s' "<app id>" | gcloud secrets versions add lore-reviewer-app-id --data-file=-
gcloud secrets versions add lore-reviewer-app-private-key --data-file=lore-reviewer.private-key.pem
printf '%s' "<installation id>" | gcloud secrets versions add lore-reviewer-app-installation-id --data-file=-
```

ESO mirrors the three into the `lore-reviewer-app` Secret in `lore-stations`,
read as `LORE_REVIEWER_APP_ID`, `LORE_REVIEWER_APP_PRIVATE_KEY` and
`LORE_REVIEWER_APP_INSTALLATION_ID`. The references are `optional`, so the
stations pod starts before the values exist; once they do, sync and restart:

```bash
kubectl -n lore-stations annotate externalsecret lore-reviewer-app force-sync="$(date +%s)" --overwrite
kubectl -n lore-stations rollout restart deploy/lore-stations
```

## The Utopia write token (`lore-utopia-lore-api-token`)

With it, lore-api sets a repo's knowledge base up on the repo's first push to
Utopia instead of waiting for someone to run the setup route (ADR-052 amendment
2026-10-15). It is also the credential every Utopia read uses (context assembly,
search-context, memory and ticket search), the one that creates each source, and
the one that runs the cleanup sweep after a tombstone. See
[How Lore syncs with Utopia](https://re-cinq.github.io/lore/contribute/utopia-sync/). It is a Utopia **personal access token with `write` scope**
(`utp_pat_…`) of a Utopia person kept for Lore, the "Lore" service person, who is
**workspace admin** of the workspace Lore's knowledge bases live in. Utopia
accepts it on the setup routes only from deeplethe/utopia#1244 on; until that
release is deployed, leave `UTOPIA_WORKSPACE_ID` unset. The token acts as that
person and can never do more than they can, and every base it creates is in
Utopia's audit log under their name.

Every base Lore creates is `restricted`: only the people on its member list, and
Utopia's system admins, read it (specs/utopia-graph-mirror FR5.6). The person who
creates a base is its admin, so the Lore person reads and creates sources in every
base this token made. Keep that person out of Utopia's system admins. A base a
person set up by hand, and every existing base after the token moves to another
person, needs the Lore person added under the base's Members in Utopia, or the
token no longer finds it. lore-api logs a `[utopia]` line at start for each of its
bases that is open, is its workspace's default base, or is not listed for the
token. Moving such bases to restricted ones is a separate step, not covered yet.

ESO mirrors it into the `utopia-token` Secret in `lore-api` (key `token`), read
as `UTOPIA_TOKEN`. The reference is `optional`, so it can be seeded after the
chart change: until it is, lore-api starts without `UTOPIA_TOKEN` and sets no
repo up by itself, and the restart below picks it up.

To mint it: sign in to Utopia as the Lore person, open **Account → Agents &
tokens → Personal access tokens**, and issue a token with scope `write`, no
knowledge-base limit (a limited token can create no base) and the longest expiry
you will rotate within (90 days by default). The value is shown once:

```bash
printf '%s' "utp_pat_…" \
  | gcloud secrets versions add lore-utopia-lore-api-token --data-file=-
kubectl -n lore-api annotate externalsecret utopia-token force-sync="$(date +%s)" --overwrite
kubectl -n lore-api rollout restart deploy/lore-api
```

The workspace id is in the Utopia URL of the workspace (`/workspaces/<id>`); set
it as `UTOPIA_WORKSPACE_ID` in lore-api's `env` in the values file.

To rotate: issue a new token the same way, add it as a new version, force-sync,
restart lore-api, then revoke the old token in the same Utopia page. A token that
expired or was revoked makes every setup, source creation and cleanup sweep fail
with a 401, each a failed mirror, logged and counted on
`lore_utopia_mirror_failures_total`, never a failed ingest. Reads from Utopia
fail too: `lore_search_context` and `lore_search_memory` answer an error, also
under `backend=both`, and not a note. The note `no Utopia reader yet` is only
given where no reader is configured at all. Sources that already exist keep
receiving pushes, because they push with their own source key.

## The Utopia source keys (`lore.utopia_kind_sources`, `lore.utopia_memory_sources`)

The keys lore-api pushes with (ADR-052) are not Secret Manager secrets. Each
source in a repo's knowledge base (`docs`, `test-coverage`, `commits`, `issues`,
`pull-requests`, `releases`) has its own key, stored in
`lore.utopia_kind_sources`, one row per repo and kind. The `memories` and
`episodes` sources of a base keep theirs in `lore.utopia_memory_sources`. Only
the `lore` role reads these tables and no route answers them. The repo's
settings hold only the knowledge base and docs source ids, since the repo read
routes serve settings whole. A source key can push to its one source and read
nothing. Utopia hands it out once, when lore-api creates the source on the first
push of that kind, using `UTOPIA_TOKEN`.

Lore has no route that changes a source's key in place. A rotation replaces the
source, and the order matters.

Utopia holds one document with a given content in a knowledge base
(specs/utopia-graph-mirror FR18.6). Deleting a source stops its key. Nothing in
this repository shows that it also removes the source's documents, and Utopia
removes documents one at a time (ADR-052). While the old documents are in the
base, an identical `test:`, `code:` or `stmt:` item pushed to the new source
comes back `duplicate`. That is a failed mirror, and the old facts stay.

So rotate in this order:

1. Remove the old source's documents in Utopia, and check that the base no
   longer holds them. Expect about 10 seconds a document (ADR-052).
2. Delete the source in Utopia, so the old key stops working.
3. Delete its row in Lore, as `lore`. The table depends on the kind.

For a repository kind (`docs`, `test-coverage`, `git-history`, `issues`,
`pull-requests`, `releases`; the `commits` source is stored as `git-history`):

```sql
DELETE FROM lore.utopia_kind_sources
 WHERE lower(repo) = lower('<o>/<r>') AND kind = '<kind>';
```

For `memories` or `episodes`, the row is keyed by base, not by repository. The
base is `<o>/<r>` for a repository, and `<org>/memory` for the memories and
episodes that name no repository:

```sql
DELETE FROM lore.utopia_memory_sources
 WHERE lower(base) = lower('<base>') AND kind = '<memories or episodes>';
```

The statement on `lore.utopia_kind_sources` does nothing for these two kinds.
The memory row also holds the memory walk's cursor, so deleting it starts that
walk from the beginning.

The next push of that kind creates a fresh source and stores its key. To refill
it:

- **Documents, commits, issues, pull requests, releases:** clear the walk
  cursors with `POST /api/repos/<o>/<r>/utopia/reset` and run
  `POST /api/repos/<o>/<r>/utopia/backfill`.
- **`test-coverage`:** first delete the repo's rows in
  `lore.utopia_pushed_items`, or both backfills skip what they believe is
  already there. Then run the backfill above for the statements, and
  `POST /api/repos/<o>/<r>/utopia/backfill/coverage` for the code items and
  the tests of the newest stored report. Those tests come without covered
  lines until the next `lore-tests.yml` run reports them again.
- **`memories` and `episodes` of a repository:** the same
  `POST /api/repos/<o>/<r>/utopia/backfill`, whose last step walks them.
- **`memories` and `episodes` of `<org>/memory`:** `POST /api/utopia/memory`.

Read each answer's `failed` count. A `duplicate` there means step 1 was not
finished.

## A repository's CI token (`LORE_INGEST_TOKEN` in the repository)

On an install that gives each repository a key of its own
(`LORE_CI_IDENTITY_TOKENS: "false"`), the repository's Actions secret
`LORE_INGEST_TOKEN` holds a `ci` token from `pipeline.api_tokens`. It is not a
Secret Manager secret: lore-api mints it and the stations write it to GitHub
on every onboarding, Update setup, move and `ingest-secret-repair` run, and
keep no copy. No person sets it.

A replaced token is not revoked at the replacement. lore-api revokes a
repository's older CI tokens when a newer one that was not handed to a person
has authenticated a request: each older token goes once it was minted more than 24
hours ago and has gone 24 hours without a request. So the old token stays
accepted until the new one is used, and up to a day longer. A token whose
write to GitHub failed stays accepted until a later one is used. This holds
while the stations ask with their own `LORE_STATION_TOKEN`; a mint that arrives
with the shared token revokes every earlier token at once and lore-api logs a
`[ci-token]` warning.

A token that leaked is revoked by hand, since a replacement alone leaves it
accepted: list the active tokens with `GET /api/tokens` (admin), find the one
named `ci:<owner>/<repo>` by its `created_at`, and revoke it with
`POST /api/tokens` and `{"action": "revoke", "token_id": "<id>"}`. Run Update
setup for the repository afterwards if its secret held that token.

On an install on identity tokens no such secret is written.

## Dashboards and Utopia

The Headlamp and Grafana sign-in credentials belong to the cluster baseline in
re-cinq/infrastructure, and Utopia's to its own chart in re-cinq/utopia; their
recipes live there.

## The failure `check-secrets.sh` exists to catch

A rotation can leave GSM on v3 while every running pod still holds v1. Nothing is
red: the pod and its peer agree, because they are both wrong in the same way. The
next unrelated restart — a node drain, a deploy, an autoscaler eviction — flips
one side and the fleet starts refusing itself. `check-secrets.sh` compares each
secret's newest enabled version against the start time of every pod that
consumes it, and fails when a pod predates the version it is supposed to be
holding.
