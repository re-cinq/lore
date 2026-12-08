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
- Documentation on the Lore site: a page per group of calls, the scope each call needs, the error codes, and a reference written from the package's types. `ProjectViews` and `OrgViews` are spelled out there, call by call.
- Works with floor 0.14.0: `@re-cinq/floor-station` and `@re-cinq/floor-studio` are optional peers at `^0.14.0`, needed only by a station and by a local run in floor studio.

### Fixed

- `startFakeLore` takes a seed of the type `Seed`, as `createTestLore` does, rather than `unknown`.
- `npm pack` of a clean checkout builds `dist` first, rather than packing a package with no code.
- The README names floor 0.14, the range the package is tested with, and links files outside the package by their address on GitHub.
