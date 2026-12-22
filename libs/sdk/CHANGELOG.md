# Changelog

All notable changes to `@re-cinq/lore-sdk` are written here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the package's
version is the Lore release it ships with.

## [Unreleased]

### Added

- `LoreClient`, a typed client for the Lore API: context from the context builder, memory and episodes, tasks, runs, loops, plans, issues, ticket search, the trace of a spec, and starting a line. Every request and answer type is generated from Lore's OpenAPI contract, and every answer is checked against it.
- `LoreClient.fromEnv()`, which reads `LORE_API_URL` and `LORE_TOKEN`.
- `projects.list`, which reads the repositories Lore has onboarded, by name, a page of 100 at most with the total. A person's token lists only the repositories that person may read. The fake Lore lists the seed's `repos`, each with an optional `team`.
- `project(repo).knowledge`: `search` finds the passages Lore keeps of a repository (documents, coverage, history, issues, memories, episodes) nearest to a question, and `fetch` reads one item by its kind and key. Both say `not_set_up` for a repository the knowledge layer holds nothing of. The fake Lore answers them from the seed's `knowledge`.
- `LoreError`, the one error every call rejects with, with a `code` such as `unauthorized`, `insufficient_scope`, `not_found` or `rate_limited`.
- `@re-cinq/lore-sdk/station`: the helpers Lore's own stations use (`resultTextFromOutput`, `parseReviewVerdict`, `eventLine`, `parsePullRequestUrl`).
- `npx @re-cinq/lore-sdk fake`, a fake Lore on `127.0.0.1` that answers from a seed file and prints `LORE_API_URL` and `LORE_TOKEN`.
- `@re-cinq/lore-sdk/testing`: `createTestLore` for unit tests, `startFakeLore` and `SeedSchema`.
- `project(repo).git.compare(base, head, { commits: true })`, which also lists the first page of commits of the comparison with each commit's `sha`, `message` and `author`; without the option the answer is as before.
- `project(repo).git.commitInfo(sha)`, one commit's message and the shas of its parents.
- `project(repo).git.resetBranch(name, sha, { expectedSha, backupTag })`: with `backupTag` Lore makes the tag at `expectedSha` and moves the branch in one atomic update, refused with `conflict` when the branch moved or the tag exists.
- `project(repo).git.pulls.forHead(branch, { state? })`, every pull request of a head branch as a list.
- `projects.organisation({ archived: false })`, which leaves the archived repositories out of the list. The fake Lore takes `archived` on a seeded repository and on an `organisation` entry, `parents`, `author` and `tags` in a repository's git seed.
- Documentation on the Lore site: a page per group of calls, the scope each call needs, the error codes, and a reference written from the package's types. `ProjectViews` and `OrgViews` are spelled out there, call by call.
- `runs.bag`, which reads a run's repository, line, outcome and reason with every item in its bag, each with its `kind`, `ref`, `by` and `sha`, so a run's work can be handed to the next line. Needs Lore 2.7.0. The fake Lore answers the seed's `bag`.
- `runs.list` takes `open: true` for the runs that are queued or running, and every run it answers carries its `startItems`. Needs Lore 2.7.0; against an earlier Lore the call still answers, without the start items and with `open` ignored. The fake Lore answers the seed's `startItems`.
- `runs.visits`, which reads the visits of one node of a run, oldest first, with what each was briefed with and what it reported. Needs Lore 2.7.0. The fake Lore answers the `visits` of the seed's nodes.
- `runs.answerVisit`, which answers a visit that waits on the floor, with a dedupe key so a retry is delivered once. It needs the `write` scope and Lore 2.7.0. The fake Lore closes the visit with the report.
- `blobs.get`, which reads the bytes and mime type of a blob a run refers to. Needs Lore 2.7.0. The fake Lore answers the seed's `blobs`. There is no call that stores a blob: a station stores bytes with `tools.produce`.
- `issues.update` also takes `labels`, which replaces the issue's labels, and `state`, which opens or closes it; `issues.list` takes `state: "all"`. Needs Lore 2.7.0.
- `issues.list` takes `creator`, the GitHub login that opened the issue, and `detail: true`, which adds each row's `body` and `author`; `issues.get` takes `detail: true`, which adds the issue's `labels`, `author` and `pullRequest`. Without `detail` the answers are what they were. The fake Lore filters by an issue's seeded `author` and answers `detail`; a seeded issue takes `author` and `pullRequest`.
- `lore.issues.search({ labels, creator, state })`, which finds the issues of every onboarded repository the token may read in one call, and names in `failed` a repository whose read failed. It rejects with `bad_request` when neither `labels` nor `creator` is given, and it does not reach a repository that is not onboarded. The fake Lore searches every seeded repository.
- `issues.addLabels` and `issues.removeLabel`, which change the labels they name and leave the others. Need Lore 2.7.0.
- `issues.comments`, which reads every comment of an issue, oldest first, each with its author's login and GitHub id, and `issues.comment`, which adds one and answers its id and url. Need Lore 2.7.0. A change made with an API token is made by Lore's GitHub App.
- `issues.canWrite`, which says whether a GitHub login has `write` access on the repository. Needs Lore 2.7.0.
- The fake Lore takes an issue's `comments` and a repository's `collaborators` in the seed, and a label, a state or a comment written through it is read back.
- `project(repo).git`, the reads of a repository on its git host: `repository` (default branch and visibility), `file` (a file's text at a ref), `branch` (its head commit), `compare` (ahead, behind and the changed files of two refs), `commits`, `commitFiles`, `pullFiles`, `checks` (check runs and commit statuses), `pulls.openForHead`, `pulls.lastClosedForHead`, `pulls.get`, and `login`, the login the changes Lore makes carry. Need Lore 2.7.0. The fake Lore answers a repository's `git` in the seed.
- `project(repo).git` changes a repository through Lore's GitHub App, with the `write` scope: `createBranch` (a branch at a commit), `resetBranch` (a forced move of a branch, never the default branch, with an optional expected head), `commit` (one commit of file changes that keeps file modes, symbolic links and submodules, never on the default branch), `pulls.create` and `pulls.update`. Need Lore 2.7.0. The fake Lore reads each change back from the seed.
- `projects.organisation`, which lists every repository Lore's GitHub App is installed on, with its visibility and whether it is onboarded. Needs Lore 2.7.0. The fake Lore answers the seed's `organisation`.
- The error code `too_large`, for a 413 such as a blob over 8 MiB.
- Works with floor 0.15.0: `@re-cinq/floor-station` and `@re-cinq/floor-studio` are optional peers at `^0.15.0`, needed only by a station and by a local run in floor studio.

### Changed

- The contract follows Lore's new `maintain` level: a person needs `maintain` on the repository, no longer `admin`, to switch and resume loops, to change its everyday settings and to set its agent secrets, and `GET /api/auth/access` takes `level=maintain`. A token keeps the scopes it needed.
- `project(repo).context.build` takes any template name, and its answer may carry `template`, the name of the template Lore assembled with; an unknown name falls back to `default`.
- The optional peers `@re-cinq/floor-station` and `@re-cinq/floor-studio` are now `^0.24.0`.

### Fixed

- `project(repo).git.resetBranch` with `backupTag` is refused with `conflict` when the branch moved or the tag exists, where it was answered with a server error: GitHub answers that refusal with an HTTP 500, so Lore now reads the branch and the tag to tell a refusal from a failure.
- `startFakeLore` takes a seed of the type `Seed`, as `createTestLore` does, rather than `unknown`.
- `npm pack` of a clean checkout builds `dist` first, rather than packing a package with no code.
- The README names floor 0.15, the range the package is tested with, and links files outside the package by their address on GitHub.
