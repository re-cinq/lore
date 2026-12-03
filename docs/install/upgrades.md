# Upgrades

One guide for each upgrade that needs more than the upgrade command: the prerequisites, the procedure with Argo CD and with Helm, how to verify it, and how to roll back.

| You run | You go to | Page |
| ------- | --------- | ---- |
| 1.3.0 | 2.2.0 | [Upgrade from 1.3.0 to 2.2.0](upgrade-1.3.0-to-2.2.0.md) |

For two releases that are not in this table, set the new chart version in your Argo CD application, or use the upgrade command of your cluster's page ([GKE](gke.md#upgrade), [AKS](aks.md#upgrade), [one machine](local.md#upgrade)), and read the notes of the release you go to.

## What holds for every upgrade

- **Two charts, in this order.** Upgrade `lore-databases` first, then `lore-install`. Use the same version for both.
- **Read the page for your two versions before you start.** A step that is done too late, such as a Secret that a new release needs, stops the upgrade.
- **An upgrade keeps your data.** The database pods and their volumes stay. No Secret that already exists gets a new value, as long as every value the chart could generate is either kept by Helm or set by you.
- **A check that stops an upgrade stops it before any workload is replaced.** The release you had keeps serving. Fix what the message names and upgrade again.
- **Going back is its own procedure.** Read [Roll back from the GitHub-decides-access release](README.md#roll-back-from-the-github-decides-access-release) before you install an older release over a newer one.

## A service of your own that starts lines

Coming from a release before 2.0.0, a run that a service of your own starts directly on the floor, with the floor's service token, gets no git credential any more: every agent of such a run is refused at clone with `403 run_start_unknown`, because Lore has no record of who started the run. From the release after 2.3.0 your service starts its lines through lore-api instead, which takes the author of the run's GitHub issue as its starter. Read [Start a line from your service](https://re-cinq.github.io/lore/station-services/start-a-line/), and switch the service over as soon as the upgrade is done: until then the runs it starts fail at clone.

## The Anthropic key on a custom base URL

Releases 2.0.0 to 2.3.0 sent `ANTHROPIC_API_KEY` as `Authorization: Bearer` on every call Lore's own services make, also to the address in `ANTHROPIC_BASE_URL`. An endpoint or a gateway that reads the key only from `x-api-key`, such as a Claude deployment in Microsoft Foundry behind an API gateway, answered each of those calls with 401. From the release after 2.3.0, with `ANTHROPIC_BASE_URL` set, Lore sends the key in the `x-api-key` header again and sends no `Authorization` header. An install without `ANTHROPIC_BASE_URL`, which calls api.anthropic.com, is unchanged: it keeps sending the key as a bearer token, which that API accepts. A proxy at `ANTHROPIC_BASE_URL` that takes the key only as a bearer token is not supported; it must read `x-api-key`. Agent pods are not affected: they read their own credentials from `agent-secrets`.

## Repositories whose default branch is not `main`

Up to release 2.3.0, a repository whose default branch has another name, such as `develop`, never ingested on a push, and the agents fetched, rebased onto and compared against `main` there. The release after 2.3.0 changes both.

- **The ingest workflow names the repository's default branch.** After the upgrade every onboarded repository shows its `lore-ingest.yml` as out of date, whatever its default branch. The web UI's home page offers one **Update setup** button for the repositories it lists, the 100 onboarded last; a repository beyond those has the same action on its own overview page. The button starts the onboarding again for each, which sets the repository's ingest address and credential again and opens a pull request with the new workflow, which you merge. For a repository on `main` the new file differs from the old one in its version line and one comment. A repository whose default branch is renamed later keeps the old name in its workflow until you run Update setup again.
- **The agents find the default branch.** The upgrade replaces the prompt the floor holds for these agents with the one this release ships: `onboard-fix-ci`, `loop-dod`, `loop-tdd-round`, `loop-test-review`, `loop-fix-ci`, `loop-sync`, `spec-draft`, `spec-rework`, `code-review` and `code-review-recheck`. If you edited one of these prompts on the Agents page, make your edit again after the upgrade. If a client pack carries its own copy of one of them, take the change into that copy. A repository's own override of an agent keeps its text.
- **To confirm,** read lore-api's log after the upgrade. The line `[lore-api] floor migrations applied: …` names `floor/0031_agents_find_the_default_branch` once, on the first start of the new release; a later start prints `none`.
