# What each release brings

This page says in plain words what changed in each release, newest first, and who the change is for. It leaves out changes nobody outside the Lore team would notice.

A release is listed here when its changes are finished, which can be a few days before the release is published. The exact list of every change is on the release's page on GitHub.

## 2.7.0

An upgrade from 2.6.0 needs no page of its own: set the new chart version, or use the upgrade command of your cluster's page, as [Upgrades](upgrades.md) says. With Utopia on a large knowledge base, read [Utopia's search indexes and job limits after 2.6.0](upgrades.md#utopias-search-indexes-and-job-limits-after-260) first, because one step of Utopia's start needs a time without pushes.

### For developers

- **A station service of your own needs no floor token and no GitHub token for most of its work.** With `@re-cinq/lore-sdk` and one Lore API token, a service can now read runs, their bags, visits and blobs, and answer a visit that waits. It can label, close and comment on issues. It can read a repository on its git host, and create a branch, commit to it and open or edit a pull request. Lore's GitHub App makes each change and Lore records it in the audit log with the name of the token. Such a token reaches onboarded repositories only, and it cannot reset or commit to a default branch. The worker that claims and reports visits still takes the floor's token. [Move to the SDK](https://re-cinq.github.io/lore/station-services/migrate-to-the-sdk/) maps each call a service makes today to its SDK method.
- **`lore_update` works again on a laptop that runs Lore from a copy of the source code, and it says when it failed.** The update did not build the SDK, so it failed, and a second try reported "already up to date" over a build that never finished. Now it builds the SDK, repeats a build that did not finish, and answers a failed update with the updater's output and no request to restart.

### For the people who run Lore

- **A newer Utopia that keeps its job queue moving.** In the version before, one large recompute could hold a knowledge base's lock for hours, and every other job of that base waited behind it. The Utopia this release ships writes a typed recompute in runs of at most 10,000 rows and commits each run. It cleans up sources one source at a time, and writes to the search index share a commit. A job that waits behind its base's lock gets its attempts back, so it no longer ends as failed for waiting. Utopia's agents leave a phrase of more than 100,000 statements to a person. Utopia also builds two search indexes when it starts: read [Utopia's search indexes and job limits after 2.6.0](upgrades.md#utopias-search-indexes-and-job-limits-after-260) before you upgrade a large knowledge base.
- **The nightly job that lowers the weight of old memories has time to finish.** The job `importance-decay` gave up after 30 seconds, and on a large memory store the work takes minutes. The job then failed although the work went on, and Argo CD showed the application as degraded. The job now waits up to 20 minutes and does not ask a second time while the first request runs.
- **A faster answer to "which tests cover this file", behind a setting that is off.** With Utopia, Lore can keep the covered lines of each source file in its own database, so the question no longer reads every test file that touches the file. The setting is `lore-platform.lore-api.utopia.coverageIndexEnabled`. Switch it on after the upgrade is complete, then run a full test report on each repository's default branch, at a time when Utopia has no jobs waiting for that repository. Switch it off again before you go back to 2.6.0. Without the setting the same question is still faster than before, because Lore now sends its reads to Utopia eight at a time.
- **An API token that Lore minted edits issues in onboarded repositories only.** A token from `POST /api/tokens` that edits an issue of a repository Lore has not onboarded is now answered `404`. People and Lore's own stations are not affected.
- **The weekly copy to Utopia includes a repository before its onboarding is finished.** A repository whose Utopia knowledge base is set up was left out of the weekly run while its onboarding pull request was open. It is now included, and when an attempted copy fails or is skipped, the run reports if its last complete copy is missing or more than eight days old.

### Fixes

- Repositories that a repository links for context appear in the assembled context again on an install that reads from Utopia. Before, the setting had no effect there.
- A code review that has to read the whole diff of a pull request no longer stalls.
- The repository page shows the onboarding checks as rows with their status, and the prompt of "Set up test commands" as formatted text with a **Copy** button beside it.

## 2.6.0

To upgrade, follow [Upgrade from 2.4.1 to 2.6.0](upgrade-2.4.1-to-2.6.0.md).

### For the people who work in a repository

- **You no longer need an administrator to add a repository to Lore.** A person who can push to a repository can onboard it. Before, only an administrator of the repository could. Running **Update setup** on a repository that is already onboarded still needs an administrator.
- **Lore brings its own workflow files up to date.** After an upgrade, Lore opens a pull request named "Update Lore workflows" in each repository whose Lore workflow file is out of date. Anyone who can push to the repository can merge it. Before, an administrator had to press **Update setup** in every repository. The repository's overview page also has a button, **Update workflows**, to get that pull request at once.
- **A repository can change how Lore's agents work for it, by pull request.** A file in the folder `.lore/agents/` of a repository changes the instructions or the settings of one agent, for that repository only. The change takes effect when it is merged into the default branch, so the team reviews it like any other change. Lore checks such files on every pull request and reports problems in a check named `lore/pack`. This is the first part of a larger feature: a repository's own skills and its own assembly lines are not included yet.
- **Sending test results to Lore is faster on large repositories.** The step in a repository's CI that reports its tests now looks only at the test files a change affects, and sends a large report in pieces.

### For the people who run Lore

- **A repository's CI no longer loses its access when a key is replaced.** This concerns an install where each repository has its own key. Before, Lore cancelled a repository's old key the moment it made a new one. If storing the new key in the repository then failed, the repository's CI was refused until someone repaired it. Now the old key keeps working until the repository's CI has used the new one.
- **Lore can read all of its knowledge from one place.** A new setting names the store that answers questions about specs, code and memory, for the whole install or for one repository. It is optional, and an install that does not set it behaves as before.
- **Utopia copes better with large uploads of test coverage.** Lore keeps track of what it still has to send to Utopia, so a restart loses nothing. Utopia's database is set up to handle large writes without filling its disk, and a busy Utopia is no longer restarted for answering slowly. The install guide now says how large Utopia's database should be.
- **Newer versions of the parts Lore installs with it:** the floor, which runs the agents, and Utopia.
- **A faster scheduler on older databases.** Some databases were missing an index that the scheduler of Lore's background work reads every 30 seconds. The upgrade adds it.

### Fixes

- The run page shows the cards of a station's attempts with even spacing, in every colour theme.
- The dashboard for Utopia counts only the jobs that are waiting, and marks a wait as a problem only after 15 minutes.

## 2.5.0 and 2.5.1

Release 2.5.1 repeats 2.5.0 with a correction to how the release itself is published. Nothing else differs.

### For developers

- **Lore's connection for Claude Code installs from npm.** The part of Lore that runs on a developer's laptop is published as the npm package `@re-cinq/lore-mcp`. A laptop can be set up without a copy of Lore's source code. It checks at the start of a session whether a newer version exists, and it keeps its helper scripts and skills in step with the version that is installed.
- **A library to build your own automation on Lore.** The npm package `@re-cinq/lore-sdk` lets a program of your own talk to Lore: read context and memory, list repositories and runs, work with plans and tickets, and build a station of your own for an assembly line. It includes a stand-in for Lore, so you can test your program on your machine without a Lore install. The **SDK** and **Station services** sections of this site describe it, with a quick guide.

### For the people who run Lore

- **Models behind a gateway that wants its own key header.** Some gateways in front of a model service refuse the usual way of sending the key and ask for it in a header of their own. New settings name that header, for Lore's own calls to an OpenAI-compatible service and for Utopia. The AKS install guide lists which part of Lore sends the key in which way.
- **Newer versions of the floor and of Utopia.**

### Fixes

- A question about which tests cover a file is answered from that file, where it could be answered from another file before.
