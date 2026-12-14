---
title: Versions
description: The SDK carries the version of the Lore release it was built from. Which SDK to install for your Lore, and what a mismatch looks like.
sidebar:
  order: 9
  label: Versions
---

The SDK is released with Lore. Each Lore release publishes `@re-cinq/lore-sdk` with the same version, built from that release's API.

## Which version to install

Install the version of the Lore you call. For a Lore at release 2.5.1:

```bash
npm install @re-cinq/lore-sdk@2.5.1
```

The SDK is on npm from release 2.5.1; an older Lore has no SDK of its own version.

The npm tag `latest` is the highest release. A patch release of an older line is published under a tag of its own, `release-2.3` for the 2.3 line, so it never becomes `latest`.

## What needs Lore 2.7.0

These methods call routes that Lore has from release 2.7.0. Against an older Lore each is answered `not_found`:

- `runs.bag`, `runs.visits`, `runs.answerVisit`, `runs.list` with `open`, and `blobs.get`
- `issues.addLabels`, `issues.removeLabel`, `issues.comments`, `issues.comment`, `issues.canWrite`, and `issues.update` with `labels` or `state`
- every method of `project(repo).git`, and `projects.organisation`

## What needs Lore 3.0.0

These options and methods arrived in release 3.0.0. Against an older Lore the new methods are answered `not_found`, and the new options are ignored or refused with `bad_request`:

- `issues.list` with `creator` or `detail`, `issues.get` with `detail`, and `lore.issues.search`
- `git.compare` with `commits`, `git.commitInfo`, `git.resetBranch` with `backupTag`, and `projects.organisation` with `archived`

The package's [changelog](https://github.com/re-cinq/lore/blob/main/libs/sdk/CHANGELOG.md) names the release each other method needs. [Move to the SDK](/lore/station-services/migrate-to-the-sdk/) maps the floor client's and GitHub's calls to these methods.

## When the versions differ

The types of the SDK are generated from the API of its own release, and every answer is checked against them.

- **An older SDK against a newer Lore** works as long as the routes it calls still answer what they did. A route that answers a new field is refused with `bad_response` where its schema allows no other field.
- **A newer SDK against an older Lore** fails where it expects what that Lore does not answer: the call rejects with `bad_response` naming the missing field, or with `not_found` for a route that Lore does not have.

Keep the two on the same version and neither happens.

A change to a route the SDK calls is listed in the package's [changelog](https://github.com/re-cinq/lore/blob/main/libs/sdk/CHANGELOG.md).

## Station packages

A station built with the SDK also uses `@re-cinq/floor-station`, and `@re-cinq/floor-studio` on your machine. The SDK names the range of both it is tested with as optional peer dependencies.
