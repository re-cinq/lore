# Upgrades

One guide for each upgrade that needs more than the upgrade command: the prerequisites, the procedure with Argo CD and with Helm, how to verify it, and how to roll back.

| You run | You go to | Page |
| ------- | --------- | ---- |
| 1.3.0 | 2.3.0 | [Upgrade from 1.3.0 to 2.3.0](upgrade-1.3.0-to-2.3.0.md) |
| 2.4.1, 2.5.0 or 2.5.1 | 2.6.0 | [Upgrade from 2.4.1 to 2.6.0](upgrade-2.4.1-to-2.6.0.md) |

[What each release brings](releases.md) says in plain words what changed in each release.

For two releases that are not in this table, set the new chart version in your Argo CD application, or use the upgrade command of your cluster's page ([GKE](gke.md#upgrade), [AKS](aks.md#upgrade), [one machine](local.md#upgrade)), and read the notes of the release you go to.

## What holds for every upgrade

- **Two charts, in this order.** Upgrade `lore-databases` first, then `lore-install`. Use the same version for both.
- **Read the page for your two versions before you start.** A step that is done too late, such as a Secret that a new release needs, stops the upgrade.
- **An upgrade keeps your data.** The database pods and their volumes stay. No Secret that already exists gets a new value, as long as every value the chart could generate is either kept by Helm or set by you.
- **A check that stops an upgrade stops it before any workload is replaced.** The release you had keeps serving. Fix what the message names and upgrade again.
- **Going back is its own procedure.** Read [Roll back from the GitHub-decides-access release](README.md#roll-back-from-the-github-decides-access-release) before you install an older release over a newer one.

## Utopia's evidence index on a large knowledge base

From release 2.6.0, Utopia reads the witnesses of a recompute from an index on its `fact_evidence` table, `fact_evidence_witness_idx`. Utopia builds it when it starts, unless the table holds more than 5 million rows or more than 1 GB on disk. In that case the build is skipped: it could keep Utopia down for a long time, or fail on Utopia's limit for temporary files. Utopia logs the warning `fact_evidence_witness_idx is not built on a base this large` and works as before, with reattest as slow as before. To get the speed-up on such a base, build the index by hand, before or after the upgrade, in a superuser session on the Utopia database:

1. Check free disk. The build needs about twice the size of `pg_relation_size('fact_evidence_pkey')`, and it writes about as much WAL.
2. Run:

   ```sql
   SET maintenance_work_mem = '1GB';
   SET temp_file_limit = -1;
   CREATE INDEX CONCURRENTLY IF NOT EXISTS fact_evidence_witness_idx
     ON fact_evidence (fact_id, chunk_id) INCLUDE (document_id, doc_version, attested_at);
   ```

3. Check that `SELECT indisvalid FROM pg_index WHERE indexrelid = 'fact_evidence_witness_idx'::regclass` returns true. A failed build leaves an index that is not valid: drop it with `DROP INDEX CONCURRENTLY fact_evidence_witness_idx` and build it again.

Utopia keeps running while the index is built. A base of about 20 GB of evidence took about half an hour.

After the upgrade, the first typed recompute of each knowledge base also walks all of its typed rows once, to copy statement evidence onto them. A base of about 430,000 typed rows took about 7 minutes. A base of several million typed rows can take hours. While the walk runs, other typed recomputes of that base wait.

## Utopia's search indexes and job limits after 2.6.0

From release 2.7.0, the Utopia that Lore installs runs five migrations when it starts. One of them needs a quiet window on a large knowledge base:

- **Two trigram indexes for substring search** (`entities_name_trgm_idx`, `facts_value_trgm_idx`). They are built inside the migration, not concurrently, so writes to `entities` and `facts` wait until both exist, and Utopia does not answer until its migrations are done. On the internal cluster, with about 23.6 million facts and 1.2 million entities, they take 1 GB and 178 MB. Plan the upgrade for a time without pushes. Utopia's startup check allows an hour for its migrations (`startupProbe.failureThreshold`, 360 checks of 10 seconds). A pod killed during a migration rolls it back, and the next pod starts over. `pg_trgm` is a trusted extension, so the database owner creates it without a superuser.
- The other four only add an index on the job queue, a table and its trigger for identity names, and a change to a trigger.

What else changes in Utopia's behaviour:

- A typed recompute writes at most 10,000 typed rows from bound statements, then commits them and queues the rest as another job, so one recompute can no longer hold its base's lock for hours.
- A typed job that finds its base's lock taken waits behind it and keeps its attempts, however long the other run takes. It no longer ends as failed for waiting.
- Utopia's agents no longer bind a phrase of more than 100,000 statements on their own. Such a phrase waits in the review queue for a person.

## Utopia's agents and typed recomputes after 2.8.0

From the release after 2.8.0, the Utopia that Lore installs runs two more migrations when it starts. Neither builds an index over a large table, so they need no quiet window:

- **A table of the statements Utopia's phrase aligner judges** (`judged_statements`) and a trigger that fills it as evidence is written. Statements from before the upgrade are marked by a job, `mark_judged_statements`, that walks each base's documents in batches. Until a base's first walk has finished, the phrase aligner waits for that base.
- **A table of changes since a base's last typed recompute** (`typed_recompute_marks`) and the triggers that fill it.

What changes in Utopia's behaviour:

- Utopia's phrase aligner no longer judges statements that only a structured source brought, such as Lore's test reports. A binding still projects every statement under its phrase, and the review queue shows that full count. A structured source can opt in with `"align_phrases": true` in its configuration.
- When the search for candidate classes fails, Utopia's category-word alignment judges only words that have no decision yet, and checks the others again ten minutes later. Before, one failed search judged every word of the base again, which took hours on a large base.
- A typed recompute reads only the statements whose sources or witnesses changed since the last one. Once a night per base, from 02:00 UTC, and on each base's first recompute after the upgrade, it still reads the whole base. That first recompute takes as long as one did before the upgrade.
- When a document is deleted, Utopia releases its source before it narrows the facts the document dated, so the next delivery to that source no longer waits for the narrowing.

## Utopia's edge sets after 2.8.0

From the release after 2.8.0, the Utopia that Lore installs (`0.1.0-re.104`) runs four more migrations when it starts. Three create or change the tables of Utopia's edge-set route, which are empty until a source writes edge sets; the fourth adds a small index. None needs a quiet window:

- **The tables of the edge sets a source writes** (`edge_sets`, `edge_set_members`), and a record of the set rows a merge of two entities moved, so its undo gives them back.
- **Two columns for the reference each end of an edge may carry**, and the unique index of `edge_set_members` rebuilt with them. On a base that holds no edge set the rebuild is instant.
- **An index over the queued quick background tasks** of the job queue (three kinds), so the worker slot kept for them finds the next one in one read. It holds queued rows only, so it builds at once.

Nothing changes in what Lore writes or reads: Lore writes a repository's links as edge sets only once that repository's relations are moved, which no install does by default.

## Utopia's token routes and review changes after 3.0.0

From the release after 3.0.0, the Utopia that Lore installs (`0.1.0-re.113`) runs three more migrations when it starts. None needs a quiet window:

- **A column for the fingerprint of what the model was shown** of each candidate class (`type_bindings.basis_content`). Nothing is filled in by the migration: a decision gets its fingerprint the next time its word is looked at, without the model being asked where the old fingerprint still matches.
- **A table for a base's glossary** of what speech-to-text mishears (`glossary_terms`), empty until a person adds a term.
- **Duplicate pairs an earlier rule closed without a person** (kept apart because one side has an identity name) go back to the review queue as pending. A pair a person kept stays kept. On a base with governance on, the governor then judges the pairs whose identity name ends with the other name, twelve pairs to a model call; an install that comes from `0.1.0-re.104` has no such pairs and the migration changes nothing.

What changes in Utopia's behaviour:

- A service that holds a personal token with `write` scope, whose owner is an Editor of the base, can decide where a phrase binds, and a token can read a phrase's bindings, what the base still has queued, and a relation's facts by what wrote them. Lore's switch-over of a repository's relations (`POST /api/repos/{owner}/{repo}/utopia/edge-switch`) needs these routes; against an older Utopia it changes nothing and fails.
- A name is embedded once per base, not once per chunk that lists it.
- A fact the errata reply gives no verdict on is not asked again, and the ontology agent waits while people have its proposals to decide.
- An entity with an identity name is a duplicate candidate only of a name its identity name ends with, and two different names meet by their name vectors from a similarity of 0.80.

## A service of your own that starts lines

Coming from a release before 2.0.0, a run that a service of your own starts directly on the floor, with the floor's service token, gets no git credential any more: every agent of such a run is refused at clone with `403 run_start_unknown`, because Lore has no record of who started the run. From the release after 2.3.0 your service starts its lines through lore-api instead, which takes the author of the run's GitHub issue as its starter. Read [Start a line from your service](https://re-cinq.github.io/lore/station-services/start-a-line/), and switch the service over as soon as the upgrade is done: until then the runs it starts fail at clone.

## The Anthropic key on a custom base URL

Releases 2.0.0 to 2.3.0 sent `ANTHROPIC_API_KEY` as `Authorization: Bearer` on every call Lore's own services make, also to the address in `ANTHROPIC_BASE_URL`. An endpoint or a gateway that reads the key only from `x-api-key`, such as a Claude deployment in Microsoft Foundry behind an API gateway, answered each of those calls with 401. From the release after 2.3.0, with `ANTHROPIC_BASE_URL` set, Lore sends the key in the `x-api-key` header again and sends no `Authorization` header. An install without `ANTHROPIC_BASE_URL`, which calls api.anthropic.com, is unchanged: it keeps sending the key as a bearer token, which that API accepts. A proxy at `ANTHROPIC_BASE_URL` that takes the key only as a bearer token is not supported; it must read `x-api-key`. Agent pods are not affected: they read their own credentials from `agent-secrets`.

## A repository's CI key is revoked only after a newer one has been used

This concerns an install that gives each repository a key of its own (`LORE_CI_IDENTITY_TOKENS: "false"`). An install on identity tokens is unchanged.

Up to release 2.5.1, every onboarding, **Update setup** and run of the `ingest-secret-repair` sweep minted a new key for the repository and revoked the earlier one in the same step, before the new key was written into the repository's `LORE_INGEST_TOKEN` secret. When that write failed, the secret held a revoked key and the repository's ingest was refused until the next successful run. From release 2.6.0, minting a key for the secret revokes nothing; the older keys are revoked once the repository's CI has used a newer one, each when it is a day old and has gone a day without a request. [A replaced key stays accepted until the new one is used](README.md#check-after-the-upgrade) has the details, and how to revoke a key that leaked.

- **The stations need their own token.** The new behaviour applies to a key the stations ask for with `LORE_STATION_TOKEN`. The install chart sets that up: `lore-platform.lore-stations.stationTokenSecret` names `lore-station-token` and `lore-platform.lore-api.stationTokenSecret` names `lore-api-station-token`. If your values point `stationTokenSecret` at the shared token (`lore-ingest-token`), or set none, each new key still revokes the earlier ones at once and `lore-api` logs a line starting `[ci-token]` that names `LORE_STATION_TOKEN`. Give the stations their own token to get the new behaviour.
- **A repository that is already stranded stays stranded until Update setup or the `ingest-secret-repair` sweep writes it a new key.** A repository whose secret write failed under an earlier release holds a key that release revoked. The upgrade does not bring that key back. After the upgrade, run **Update setup** for the repository once, or the `ingest-secret-repair` sweep; from then on a failed write costs it nothing.
- **The keys your repositories hold today are kept.** Every key that exists at the upgrade counts as one a repository's secret may hold, and so does every key an older `lore-api` mints while the upgrade rolls out or after a rollback. A key you ask for yourself after the upgrade does not revoke such a key; it is revoked once the repository's CI has used a newer one, like any other. Only a key the new `lore-api` mints at a person's request is recorded as handed to a person.
- **Nothing has to be rolled in an order.** The change is in `lore-api` and two migrations, `0158_api_tokens_handed_to_person` and `0159_api_tokens_repo_ci_active_idx`. Stations of the older release get the new behaviour from the new `lore-api`. As long as a `lore-api` of the older release still answers, during the rollout or after a rollback, a key it mints revokes the earlier ones at once, as before.
- **The migrations pause requests on `pipeline.api_tokens` briefly.** Every request that authenticates with a stored token (a web session, a service token, a repository's CI key) writes to that table. The first migration adds one column: it holds every read and write of the table for the moment of a catalog change and rewrites nothing. The second builds one index in a transaction of its own: while it reads the table once, requests that authenticate with a stored token wait, and reads go on; the build is ended when it has run for 2 minutes. Each migration gives up, and the upgrade stops before any workload is replaced, when it cannot get its lock within 10 seconds. To have no pause from the build, create the index by hand before you upgrade, which the second migration then finds and leaves alone:

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS api_tokens_repo_ci_active_idx ON pipeline.api_tokens (github_repo_id) WHERE kind = 'ci' AND revoked_at IS NULL;
  ```

  If that build is cancelled, the migration stops over the invalid index it leaves and names the `DROP INDEX CONCURRENTLY` that removes it.

## Secrets for agents need the new agent definitions

From the release that runs the floor 0.21.1 and the agent subsystem v0.23.0, an agent can read secrets from a Kubernetes Secret kept for its repository. See [Pass secrets to agents](https://re-cinq.github.io/lore/run/agent-secrets/).

- **With Argo CD, the sync applies the new custom resource definitions.** Argo CD applies the definitions in the chart like every other object, so there is nothing to run. After the sync, check them with the command below.
- **With Helm, apply them once after the upgrade.** Helm installs them with a new install and never changes them on an upgrade. Run `helm show crds oci://ghcr.io/re-cinq/charts/lore-install | kubectl apply --server-side -f -`.
- **With Flux, set `spec.upgrade.crds: CreateReplace` on the `HelmRelease`**, or apply them once as with Helm. Flux leaves the definitions alone on an upgrade unless that is set.
- **Check that the cluster has them.** `kubectl get crd agents.agents.re-cinq.com -o jsonpath='{.spec.versions[0].schema.openAPIV3Schema.properties.spec.properties.secrets.items.properties.secret.type}'` prints `string` once the new definitions are in place, and nothing before.
- **Nothing else changes if you skip it.** Agents that name no secret run as before. A run whose agent names one fails when that agent starts, and says the field `spec.secrets[0].secret` is unknown.
- **A secret is never read from another Secret.** The floor refuses such a run on a cluster whose agent subsystem is older than v0.23.0, and on one whose definitions are older, instead of reading the key from `agent-secrets`.

## Agent secrets are set in Lore

From the release that runs the floor 0.22.0, an admin of a repository sets its agent secrets on the repository's Settings page. See [Pass secrets to agents](https://re-cinq.github.io/lore/run/agent-secrets/).

- **The upgrade adds two cluster-scoped objects.** A `ValidatingAdmissionPolicy` and its binding let the floor's cluster agent write only the Secrets it made itself, in the namespace agents run in. Whoever runs the upgrade needs the right to create them.
- **The floor's cluster agent may now create and patch Secrets** in the namespace agents run in. It cannot read or list them, and the policy above limits what it writes.
- **On Kubernetes older than 1.30, switch it off.** The policy needs 1.30. Set `floor.clusterAgent.manageRepositorySecrets: false` in your values file: the upgrade then adds neither the policy nor the rights, and the Agent secrets card says that no cluster can take a secret.
- **A Secret you created with `kubectl` is left alone.** The floor changes only Secrets it made. To move such a repository to the card, delete its Secret once and save the keys again on the card.

## Maintainers run loops and settings after 4.0.0

From release 2.0.0 to 4.0.0, switching a loop, changing a repository's settings and setting its agent secrets needed the admin role on GitHub. From the release after 4.0.0, the maintain role is enough. There is no setting for this: it holds on every install.

- **What still needs an administrator:** the public mirror, the base image, agent definitions, the Utopia setup, CI tokens and **Update setup**.
- **Check who has the maintain role.** Those people can now switch auto-merge on, which lets Lore merge pull requests without a person, and set and remove the secrets your agents use. Lore never shows a value, and the audit log records who changed which key.

## An install chooses its agent CLI versions

From the release that runs the floor 0.23.1 and the agent subsystem v0.24.1, your values file can name the version of each agent CLI (Claude Code, Codex, Gemini CLI, OpenCode) a run installs. Nothing changes until you set one: a run installs the version the subsystem's release was tested with.

```yaml
floor:
  subsystem:
    cli:
      claude: "2.1.311"
```

- **A change reaches the next run.** Nothing restarts. The version holds for the whole install, not for one agent or repository.
- **The upgrade stops over a value that is not a version**, and names it. [Choose the agent CLI versions](https://re-cinq.github.io/ai-agent-subsystem/tasks/choose-cli-versions/) lists what is accepted and how each download is verified.
- **Agents that name a secret now run.** The upgrade adds the ConfigMap `agent-subsystem-versions` to the namespace agents run in. Without it the floor did not know which subsystem the cluster runs, and refused every run whose agent names a secret.
- **If you created that ConfigMap yourself, delete it before a Helm upgrade.** Helm stops over an object it did not create. Argo CD takes it over.

## A person with write access can onboard a repository

Up to release 2.5.1, onboarding a repository needed an administrator of it. From release 2.6.0, a person with write access can onboard a repository the Lore GitHub App is installed on. There is no setting for this: it holds on every install.

- **What the person's request does.** It queues the onboarding and cuts its branch, with the person's own access. It sets nothing that GitHub keeps for administrators.
- **What Lore's App does.** The first step of the onboarding run creates the repository's webhook and sets its `LORE_INGEST_URL` and `LORE_CI_AUTH` variables, and on an install that gives each repository a key of its own (`LORE_CI_IDENTITY_TOKENS: "false"`) its `LORE_INGEST_TOKEN` secret. Nobody reviews these: only the files are reviewed, in the onboarding pull request. If you do not want that on a repository, do not install the App on it.
- **The run checks the person again.** Before each step that writes as the App, Lore reads from GitHub that the person who started the onboarding still has write access, that the repository is still the one they asked for, and that the App's installation is active and holds it. A step that finds otherwise fails with the reason and writes nothing.
- **No pull request without a way back to Lore.** A first onboarding whose variables, or whose secret on an install with a key per repository, could not be set opens no pull request. The run fails and names what is missing. Fix it (usually a permission of the App) and onboard again.
- **Onboarding again still needs an administrator.** Once a repository's onboarding pull request has merged, **Update setup** needs an administrator of the repository, as before.
- **During the upgrade, and a rollback.** While the stations service has not started on the new release, a first onboarding is refused with "an upgrade of Lore is in progress"; try again a few minutes later. **Update setup** is not affected. The refusal ends when the new stations pod has started, which can be a few minutes before the old pod has stopped: a first onboarding started by a person with write access in those minutes may be run by the old pod, which does not check who started it and opens the pull request even when the variables or the secret could not be set. This is a known limit of the upgrade to this release; to avoid it, start no first onboarding until the old stations pod is gone. To roll back, roll back lore-api first and the stations service after it: stations rolled back alone leave lore-api queuing first onboardings for a stations service that no longer checks who started them, until that service has restarted.
- **Who started an onboarding.** The audit log holds two entries for each onboarding run, `onboard_enrol_started` and `onboard_enrol_finished`. Each names the person who started it, by their GitHub id, or `schedule` for a run a token asked for, and the second says which of the webhook, the variables and the secret were tried and which were set.

## Repositories whose default branch is not `main`

Up to release 2.3.0, a repository whose default branch has another name, such as `develop`, never ingested on a push, and the agents fetched, rebased onto and compared against `main` there. The release after 2.3.0 changes both.

- **The ingest workflow names the repository's default branch.** After the upgrade every onboarded repository shows its `lore-ingest.yml` as out of date, whatever its default branch. Nobody has to click: the workflow updates arrive as pull requests, on every install, whatever `LORE_REPOSITORY_MOVES` says. For a repository on `main` the new file differs from the old one in its version line and one comment.
- **Lore opens the pull request itself, from release 2.6.0.** Up to release 2.5.1 an administrator of each repository ran **Update setup** to get the new workflow. The reconciliation job, which runs every hour at minute 17, opens one pull request, "Update Lore workflows", from the branch `lore/identity-token-workflow` in each onboarded repository whose `lore-ingest.yml` is missing or older than this release's. A person with write access to the repository merges it, subject to the repository's own branch rules; nobody needs to be an administrator. The pull request changes nothing about how the workflow authenticates, and the job sets no variable, secret or webhook for it. One run writes for at most 25 repositories and leaves the rest to the following runs, so a large install takes a few hours. No setting switches this off: a repository that wants an administrator to decide when its CI files change puts a CODEOWNERS entry on `.github/workflows/lore-*.yml`.
- **A person with write access can ask for one repository's pull request at once.** The repository's overview page offers **Update workflows** while its ingest workflow is missing or out of date. Lore opens the pull request within about a minute.
- **What can hold a pull request back.** The job opens nothing while the repository's onboarding or **Update setup** is running or its pull request is open, and nothing while its own pull request is open. It leaves a branch named `lore/identity-token-workflow` alone when no pull request of Lore's was ever opened from it: delete or rename that branch. GitHub refuses the commit when the GitHub App lacks Workflows: Read and write. Each failure is that repository's `last_error`, starting with `workflow:`, in `GET /api/admin/repository-moves`, and the job tries again on a later run.
- **Update setup is still there, and still needs an administrator of the repository.** It sets the repository's ingest address and credential again, and its pull request also carries the spec-impact workflow and the other files onboarding writes. The job updates the spec-impact workflow only in a repository that authenticates with identity tokens while the repository moves are on; everywhere else that file waits for Update setup. A repository whose default branch is renamed later keeps the old name in its workflow until you run Update setup again.
- **The agents find the default branch.** The upgrade replaces the prompt the floor holds for these agents with the one this release ships: `onboard-fix-ci`, `loop-dod`, `loop-tdd-round`, `loop-test-review`, `loop-fix-ci`, `loop-sync`, `spec-draft`, `spec-rework`, `code-review` and `code-review-recheck`. If you edited one of these prompts on the Agents page, make your edit again after the upgrade. If a client pack carries its own copy of one of them, take the change into that copy. A repository's own override of an agent keeps its text.
- **To confirm,** read lore-api's log after the upgrade. The line `[lore-api] floor migrations applied: …` names `floor/0031_agents_find_the_default_branch` once, on the first start of the new release; a later start prints `none`.
