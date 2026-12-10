# What each release brings

This page says in plain words what changed in each release, newest first, and who the change is for. It leaves out changes nobody outside the Lore team would notice.

A release is listed here when its changes are finished, which can be a few days before the release is published. The exact list of every change is on the release's page on GitHub.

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
