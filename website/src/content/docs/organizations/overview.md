---
title: One install for several organizations
description: What it means for one Lore install to serve several GitHub organizations, what stays shared, what it does not do, and what must be in place on GitHub before you configure it.
sidebar:
  order: 1
  label: What it is, and before you start
---

:::caution[Not yet proven end to end on two organizations]
The parts on these pages are built and tested one by one. One install working two organizations from sign-in to a merged pull request has not been run end to end yet. These pages describe what the code does.
:::

This needs release 2.1.0 or newer.

A company with several GitHub organizations can run one Lore install for all of them. You name the organizations in the install's values. A member of any of them can sign in, and Lore works each repository through the GitHub App installation of the organization that owns it.

## What it is

- **One install, one list.** The operator of the install names the organizations it serves. Only those can be connected. An installation of the App on any other account is refused, and its members cannot sign in.
- **The organizations trust each other.** A member of any listed organization is a member of the install.
- **One main organization.** One of them is the main organization. It names the install and the shared memory base. It has no special standing at sign-in, and none in which installation works a repository.
- **A single-organization install is unchanged.** An install that names one organization and one installation ID starts and works as before, with nothing to change.

## What stays shared

Everything Lore shares across an install today stays shared across all of its organizations:

- settings, including the settings an administrator edits
- agent definitions and the skill catalogue
- API tokens
- memory, the knowledge graph and context across repositories
- the client pack

Every signed-in member is an administrator in Lore today. So a member of one organization can change a setting that applies to all of them.

## What it is not

- **It does not separate tenants.** There are no roles besides administrator, no memory or settings per organization, and no cost split by organization. Use separate installs for organizations that must not see each other's work.
- **One GitHub host per install.** All organizations are on github.com, or all on the same GitHub Enterprise Server.
- **A personal account admits nobody.** A personal account can be listed and connected so Lore can work its repositories. Nobody signs in through it.

## Before you start

### The App must be installable on any account

On the App's settings page, under **Where can this GitHub App be installed?**, choose **Any account**. GitHub lets an App that is limited to its own account be installed nowhere else, so the second organization could not install it.

This does not open the install to others. Lore serves only the organizations you list, whoever installs the App.

### The same App on every organization

One Lore GitHub App is installed on each listed organization. Do not create an App per organization: the install holds one App ID and one private key.

If you use the reviewer App, the second App that approves the pull requests Lore opened, install that same reviewer App on each organization too. Where it is not installed, Lore falls back to its own App for that organization's repositories. See [Day to day](/lore/organizations/day-to-day/#the-reviewer-app).

### An owner of each organization installs it

Only an owner of an organization can install an App on it. An owner of each listed organization opens the App's public page, `https://github.com/apps/<slug>`, installs it there, and so approves its permissions for that organization. They choose all repositories, or the ones Lore should work in.

### The permissions, on each organization

The App's permissions are set once, on the App. Each organization accepts them when its owner installs the App. They are the ones of [GitHub App setup](/lore/install/github-app/#permissions).

One of them decides sign-in: **Members, read-only**, under Organization permissions. Lore asks each organization whether a person is its member, through that organization's own installation. Without Members (read) there, GitHub refuses the question and members of that organization cannot sign in.

When you change a permission on the App later, GitHub asks each organization to accept the change. Until an owner of an organization accepts it, that organization's installation keeps the old permissions.

### The App's own webhook

Switch the App's webhook on, with the address `https://<api host>/api/webhook/github-app` and a secret. This is how Lore hears, without an operator, that an owner installed, suspended or removed the App on an organization. [Connect each organization](/lore/organizations/configure/#what-lore-records-and-when) says what Lore does with each event, and [GitHub App setup](/lore/install/github-app/#1-the-github-app) where the secret goes.

## Next

1. [Configure and connect](/lore/organizations/configure/): the values, and installing the App on each organization.
2. [Day to day](/lore/organizations/day-to-day/): who signs in, how repositories are worked, adding and removing an organization.
3. [Upgrade, checks and troubleshooting](/lore/organizations/checks/).
