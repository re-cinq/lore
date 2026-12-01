---
title: Day to day
description: Who can sign in to an install for several organizations, which repositories a person sees, which installation works a repository, the reviewer App, and what happens when an organization is added, removed, suspended or uninstalled.
sidebar:
  order: 3
---

:::caution[Not yet proven end to end on two organizations]
See [the note on the first page](/lore/organizations/overview/). This page describes what the code does.
:::

## Who can sign in

A person can sign in when they are an active member of at least one listed organization. Lore asks each organization through that organization's own installation.

- A person who is a member of none is sent back with the message "Your GitHub account is not a member of the organisation that runs this Lore." The error code is `not_in_org`.
- When the App cannot ask an organization, because Members (read) is missing there, the message is "Lore's GitHub App cannot ask GitHub whether you are a member of the organisation." The error code is `install_fault`.
- An organization that is listed and not connected counts as "not a member".

Every five minutes Lore checks again. A person who is still an active member of at least one listed organization stays signed in. Only when they are a member of none are their sessions and the tokens they minted ended, within those five minutes.

## Which repositories a person sees

A person sees the repositories they can open on GitHub, across every connected organization. Lore gathers that list at sign-in and refreshes it every five minutes, through each installation that is recorded and not suspended.

- A repository that was created, or that the person was given access to, appears within five minutes.
- A person removed from a repository, or from one organization, loses those repositories within five minutes and keeps the others.
- A suspended organization's repositories are left out, and the others are still listed.
- When GitHub cannot be reached, Lore refuses the refresh. It does not answer with part of the list.

Onboarding offers the same repositories.

## Which installation works a repository

Every action of Lore on a repository goes through the installation of the organization that owns it. Lore never uses one organization's installation for another's repository.

| Action | Through |
| --- | --- |
| An agent run's clone and push, and the pull request it opens | the owner's installation: lore-api mints the run's short-lived token from it |
| Reviews and review comments | the owner's installation, or the reviewer App's installation on that owner |
| A release | the installation of the released repository's owner |
| Mirror sync | each side through its own owner. A private repository and its public mirror may sit in two different listed organizations |
| Reads of the client pack | the installation of the pack repository's owner |

### The reviewer App

The reviewer App approves the pull requests Lore itself opened. With several organizations:

- Lore asks GitHub, as the reviewer App, for that App's installation on the repository's owner. It needs only the reviewer App's ID and private key for that.
- `LORE_REVIEWER_APP_INSTALLATION_ID`, the `installation-id` of the Secret `lore-reviewer-app`, is used only for repositories of the main organization.
- Where the reviewer App is not installed on an owner, Lore posts as its own App there. GitHub refuses an approval from the author, so the pull requests Lore opened in that organization wait for a person.

### Memory with no repository

A memory or an episode that names a repository belongs to that repository. One that names none goes to the shared base of the main organization, `<main organization>/memory`, whichever organization its writer belongs to.

## Adding an organization later

1. Have an owner of the new organization install the App there.
2. Add its login to `global.github.orgs` and upgrade.
3. Open **Settings → GitHub**. The organization shows **Installed**. lore-api recorded the installation when it started with the new list.

In the other order it also works: an organization that is listed first shows **Not connected** until the App is installed there.

Its members can sign in once both are done, and its repositories appear at onboarding.

## Removing an organization

Remove its login from `global.github.orgs` and upgrade. When lore-api starts with the new list:

- It removes the recorded installation of that organization.
- Its repositories are paused, as described below for an uninstalled App. What Lore already ingested from them stays readable.
- A person who belongs only to that organization is signed out at their next membership check, within five minutes, and their tokens end with their sessions. A person who also belongs to another listed organization stays.

Uninstall the App on that organization on GitHub as well. Removing it from the list stops Lore; uninstalling takes the App's access away.

## When an owner suspends or uninstalls the App

An owner of an organization can suspend or uninstall the App on GitHub at any time. With the App's webhook on, Lore hears of it at once:

| Event | What Lore does |
| --- | --- |
| The App is suspended | Stores the time of the suspension. Settings shows **Suspended**. |
| The App is unsuspended | Clears it. Settings shows **Installed** again. |
| The App is uninstalled | Removes the recorded installation. Settings shows **Not connected** while the organization stays on the list. |

From then on, for that organization's repositories:

- **No new work starts.** The loops, the scheduled sweeps and the reviews of new pull requests skip them.
- **A run that needs a credential is refused, and says why.** `POST /api/floor/git-credential` answers `409` with `installation_suspended` or `organization_not_connected`, and the run's log carries that name.
- **Other calls fail with the same names.** The error text is `installation_suspended: the GitHub App installation for organization <org> is suspended`, or `organization_not_connected: no GitHub App installation is recorded for organization <org>`. Lore does not ask GitHub in either case.
- **What was ingested stays readable.** Context, memory and past runs of those repositories are still there.
- **The other organizations are not affected.**

It resumes by itself when the App is unsuspended or installed again.

People who belong only to that organization can no longer be confirmed as members. They are signed out at their next check, within five minutes.

## The names Lore answers with

| Name | Status | Where | Meaning |
| --- | --- | --- | --- |
| `organization_not_configured` | `403` | `POST /api/github/installations` | The account is not on the list |
| `not_in_org` | `403` | `POST /api/github/installations` | The person connecting is not a member of that organization |
| `not_in_org` | a redirect to the sign-in page | sign-in | The person is a member of no listed organization |
| `organization_not_connected` | `409` | `POST /api/floor/git-credential` | No installation is recorded for the repository's owner |
| `installation_suspended` | `409` | `POST /api/floor/git-credential` | The owner's installation is suspended |
