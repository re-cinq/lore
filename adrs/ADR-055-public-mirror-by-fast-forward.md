---
adr_number: 55
title: "A public mirror is published by fast-forward"
status: in progress
date: 2026-11-20
deciders: ["Platform Engineering"]
domains: [release, github, ci, security]
---

# ADR-055: A public mirror is published by fast-forward

**Status**: Accepted on 2026-11-20
**Date**: 2026-11-20
**Deciders**: Platform Engineering

---

## Context

Security work has to happen in a private repository, and the code, the images and the release notes still have to reach people outside as versioned releases. The private repository's `main` is therefore published to a public repository, the mirror. The mirror holds what the private repository holds, so it also holds `.github/workflows/`, and those workflows must not do on the mirror what they do here: commit to `main`, release a second time, or post to Lore.

(ADR-054 is taken by a pull request that has not merged, so this record is ADR-055.)

## Decision

- One Actions variable, `LORE_MIRROR`, set to `true` on the public repository only, switches its workflows off. Every job of every workflow that a push, a tag, a schedule, a `workflow_run` or a release starts carries `vars.LORE_MIRROR != 'true'` in its `if`, alone or and-ed with the job's own condition, including a job that calls a reusable workflow. ([validated by every job of every workflow that push, schedule, workflow_run, release or a tag starts carries the LORE_MIRROR guard @4a1fd44e](../scripts/ci/mirror-guards.test.mjs#L211))
- The version is stamped at package time. `scripts/ci/package-install-chart.sh` writes the released version into the five image tags of the staged copy of `deploy/install/values.yaml`, so no commit is needed before a release tag. ([validated by stamping v9.8.7 sets the four image tags and the agent image to v9.8.7 @14a2fcc8](../scripts/ci/install-pins.test.mjs#L74))
- The pin check reads the packaged archive and nothing else. ([validated by the pin check passes on an archive stamped v9.8.7 for v9.8.7, with no checkout around it @56adb41d](../scripts/ci/install-pins.test.mjs#L104))
- The release workflow completes a GitHub Release that already exists, which the automated release line may have created with the summary, by appending the chart and image lines to its body, and creates the release when there is none. ([validated by the release job appends to a release that exists, creates one otherwise and keeps --verify-tag @7e019b21](../scripts/ci/deploy-workflows.test.mjs#L122))

## Rationale

The decisions of the release story that this repository's tests do not reach, because the release line and the push live in Lore's services:

- The public repository's `main` is the private repository's `main`: the same commits, moved by fast-forward and never forced. A public `main` that is not an ancestor of the private one fails the release and is never overwritten.
- Everything on the private `main` is published. There is no approval gate between the two.
- Images are built once, in the private repository. A release tags the digests our own cluster runs, and nothing is built from the public repository.

Why:

A fast-forward keeps one history. A force push would let a mistake on the public side be repaired by rewriting it, and would hide the difference between what was published and what was meant to be. Publishing everything keeps the rule small: the private repository is the place to hold work back, not a second review of what to publish. A variable is the least a workflow can read without a file that differs between the two repositories, since a file that differs is a commit that cannot be fast-forwarded.

## Consequences

- Commit messages, branch names in merge commits and `#123` references become public with the commit. A `#123` in a private message links to an unrelated public issue or pull request.
- A commit made on the public repository, by a person or by a workflow, blocks the next release until someone reconciles the two histories by hand. This is why every job that commits there is guarded.
- The first release publishes everything on the private `main`, history included. A secret scan comes before it.
- A release tag pushed to the public repository runs no release workflow there; the one run is the private repository's.
- `lore-ingest.yml` carries no guard: its content is the template Lore installs in every onboarded repo, so guarding it means a new template version for all of them. Until that is decided, the workflow is disabled in the public repository's Actions settings as a rollout step.
- The install guide names no version: its commands install the latest release, and a reader who wants another adds `--version`.

## Amendment 2026-11-20: commits flow both ways

Every commit on the public repository's `main` also arrives on the private repository's `main`; only the two default branches matter.

- The private default branch is the only place where the two histories are merged. Lore never pushes to it.
- When the public `main` holds commits the private `main` lacks, Lore copies the public `main` to the branch `sync/public-main` of the private repository, fast-forward only, and keeps one pull request open from it into the default branch. That pull request goes through the private repository's normal CI and review.
- It is merged with a merge commit. A squash or a rebase makes new commits, so the public head is still not an ancestor of the private `main` and the next release cannot fast-forward the public repository. When Lore finds the newest sync pull request merged that way, it comments once on it and opens a new one.
- A sync branch that holds commits the public `main` lacks is reported and left alone, never forced.
- The sync runs on the release tick's 15 minutes, at once on a push to the mirror's default branch (the one event of a mirror the stations drain no longer drops), and when a release finds the public `main` diverged, whose failure then names the sync pull request.
- The rest of the decision stands: the release still fast-forwards the public `main` to the private head and never forces it. After a merge commit the public head is an ancestor of the private `main`, so that fast-forward succeeds.

## Amendment 2026-12-01: the documentation site is published from the public repository

The documentation site under `website/` is public, so it is built and published where the public repository is, and not from here.

- `docs.yml` deploys the site to the public repository's GitHub Pages, and each of its jobs carries `vars.LORE_MIRROR == 'true'`, the opposite of the guard above: on the public repository the jobs run, here they are skipped. ([validated by every job of a workflow that publishes from the public repository runs on the mirror only @f33c86df](../scripts/ci/mirror-guards.test.mjs#L252))
- The guard test exempts `docs.yml` from the usual guard through its explicit list and holds it to this one. ([validated by a workflow held to the mirror-only guard passes the usual check through the exemption list alone @51ff6d82](../scripts/ci/mirror-guards.test.mjs#L262), [validated by flags a job of a mirror-only workflow that has no if, or carries the usual guard @ce9d2a3a](../scripts/ci/mirror-guards.test.mjs#L234))

## Amendment 2026-12-05: the npm packages are built on the public repository

Proposed; awaits acceptance.

npm's provenance attestation needs a public source repository, so Lore's npm packages (`@re-cinq/lore-sdk` from `libs/sdk`, and `@re-cinq/lore-mcp` from `apps/mcp-server`, the bundle of `specs/npx-install`) are built and published on the public repository. `npm-publish.yml` holds the job that publishes `@re-cinq/lore-sdk`; the job for `@re-cinq/lore-mcp` is the one `specs/npx-install` adds. They are the only release artifacts built there: images and charts are still built once, on the private repository, and a release only retags them. ([validated by ADR-055 names @re-cinq/lore-mcp and @re-cinq/lore-sdk as the only release artifacts built on the public repository @15dc72fd](../scripts/ci/adr-amendments.test.mjs#L16), [validated by ADR-055 keeps images and charts built on the private repository @b438c77a](../scripts/ci/adr-amendments.test.mjs#L29), [validated by ADR-055 says npm-publish.yml publishes @re-cinq/lore-sdk and that the job for @re-cinq/lore-mcp comes with specs/npx-install @a9f5688b](../scripts/ci/adr-amendments.test.mjs#L36))

- `npm-publish.yml` starts on the `v*` tag the release pushes to the public repository and builds from that tag, which is the commit the private release tagged; each of its jobs carries `vars.LORE_MIRROR == 'true'`, so here they are skipped. ([validated by runs on v* tags and by hand, with read-only contents and an identity token for the publishing job alone @7bb4ec7d](../scripts/ci/npm-publish-workflow.test.mjs#L15), [validated by checks out the tag it publishes, the pushed one or the one given by hand @e071aa03](../scripts/ci/npm-publish-workflow.test.mjs#L124), [validated by every job of a workflow that publishes from the public repository runs on the mirror only @f33c86df](../scripts/ci/mirror-guards.test.mjs#L254), [validated by ADR-055 builds the npm packages from the v* tag, the commit the private release tagged @33907a0f](../scripts/ci/adr-amendments.test.mjs#L22))
- The package's version is stamped from the tag before the build, the job fails before publishing when the manifest and the tag disagree, and a version npm already holds is not published again. ([validated by stamps the version, builds, checks the manifest against the tag and only then publishes @c48063c7](../scripts/ci/npm-publish-workflow.test.mjs#L32), [validated by publishes with provenance, public access and the stamped dist-tag, and nothing for a version npm holds @df766200](../scripts/ci/npm-publish-workflow.test.mjs#L48), [validated by stamps 2.3.1 over 0.0.0 and keeps every other byte of the manifest @f13fe826](../scripts/ci/stamp-npm-version.test.mjs#L102), [validated by check passes a manifest stamped from the tag and fails one that is not @809b90c5](../scripts/ci/stamp-npm-version.test.mjs#L158), [validated by stamp prints skip=true when npm already holds 2.3.1, and latest for a package npm answers 404 for @adb5877a](../scripts/ci/stamp-npm-version.test.mjs#L130))
- The guard test exempts `npm-publish.yml` from the usual guard through its explicit list and holds it to the mirror-only one, as it does `docs.yml`. ([validated by a workflow held to the mirror-only guard passes the usual check through the exemption list alone @51ff6d82](../scripts/ci/mirror-guards.test.mjs#L264), [validated by flags a job of a mirror-only workflow that has no if, or carries the usual guard @ce9d2a3a](../scripts/ci/mirror-guards.test.mjs#L236))
