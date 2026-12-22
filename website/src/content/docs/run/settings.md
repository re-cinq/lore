---
title: Settings
description: Every setting of a repository's Settings page, its Loops tab and the organization's Settings page, what each one does and its default.
sidebar:
  order: 2
---

This page lists the settings an operator of a Lore install can change in the web UI, in the order the pages show them. A repository has two places for its settings: the **Settings** tab and the **Loops** tab. The organization has one **Settings** page, at the bottom of the sidebar.

## A repository's loops

Each loop is switched on and off on the repository's **Loops** tab. What each loop does is described in [What Lore is](/lore/start/what-is-lore/#the-loops).

| Loop | Settings key | Default |
| --- | --- | --- |
| Implementation loop | `implementation_loop.enabled` | off |
| Code review | `auto_review` | off |
| Auto merge | `auto_merge.enabled` | off |
| Issue triage | `issue_triage.enabled` | on |
| Spec upkeep | `spec_upkeep.enabled` | on |
| Daily digest | `digest.enabled` | off |
| Spec tickets | `spec_tickets.enabled` | on |

"On" by default means the loop runs until someone switches it off. A loop that ran out of model credit is paused by Lore without touching its switch. Switching it on again, or resuming it from the Loops tab, lifts the pause.

No loop works on a repository whose onboarding pull request has not merged. See [Onboard a repository](/lore/run/onboard/).

## A repository's Settings tab

The tab is at `/repos/<owner>/<repo>/settings`. One **Save Settings** button saves every card.

### General

| Setting | What it does | Default |
| --- | --- | --- |
| Team | names the database schema the repository's ingested context is stored in, when a schema of that name exists. Otherwise the context goes to the shared schema | empty |
| Slack Channel ID | the Slack channel the daily digest and the release announcements of this repository are posted to | empty: nothing is posted |
| Dispatch Label | the issue label that puts an issue in the implementation loop's backlog. `lore:implementation` does the same whatever this says | `lore` |
| Base image | the execution image this repository's agents run in, chosen from the images the platform approves | inherit the organization default |

### Run policy

| Setting | What it does | Default |
| --- | --- | --- |
| Trust Level | which kinds of work Lore may start on the repository, see [Trust level](#trust-level) | Implementation |
| Auto merge: hours a pull request stays open before it merges | how long the auto-merge loop waits after a pull request opens | 24 |
| Implementation loop: close a ticket a merged pull request already did | before the definition-of-done agent runs, a small model reads the merged pull requests that touched the files the ticket names and closes the ticket when one already did the work | off |
| Implementation loop: tickets worked at once | how many tickets of this repository the loop works in parallel, from 1 to 5 | 1 |
| Implementation loop: ticket pull requests open at once | while this many ticket pull requests are open, the loop starts no new ticket. From 1 to 20 | empty: no limit |

### Trust level

The trust level limits which kinds of work Lore starts on the repository.

| Level | Implementation loop | Feature planning | Onboarding |
| --- | --- | --- | --- |
| Docs | no | yes | yes |
| Tests | no | yes | yes |
| Implementation | yes | yes | yes |
| Full | yes | yes | yes |

Lore starts no other kind of work, so Implementation and Full allow the same work. Each merged pull request of Lore's work counts towards the next level, and after 3 at one level the repository moves up a level by itself. A repository with no level saved has no limit and does not move.

### Cross-repo context

| Setting | What it does | Default |
| --- | --- | --- |
| Repos to include | other repositories whose context is searched too when context is assembled for this one. The link goes both ways: adding a repository here adds this one to its list | none |

### Daily digest

The digest posts to the Slack Channel ID set under General. Without one, the settings save and nothing is sent. Its on/off switch is on the Loops tab.

| Setting | What it does | Default |
| --- | --- | --- |
| Time, days and time zone | when the digest is posted | 09:00, Monday to Friday, `Europe/Berlin` |
| Sections | what the post holds: what each person did (merged pull requests, closed issues), what each person does next (open pull requests, assigned issues), and an opening line written by an agent | all three |
| Voice (optional) | who the agent writes the opening line as, up to 200 characters | empty: a plain tone |

### Public mirror and releases

| Setting | What it does | Default |
| --- | --- | --- |
| Public mirror | `owner/name` of a published copy of this repository. Nothing runs there, and its name answers with this repository's knowledge | empty: no mirror |
| Release on the schedule below | releases everything merged since the last release on a schedule. With a public mirror, a release also pushes the default branch there. **Release now** is on the Changelog tab | off |
| Time, days and time zone | when the scheduled release runs | 09:00, Monday, `Europe/Berlin` |

### Agent secrets

Credentials this repository's agents need for their work, such as a private package registry's token. The card saves each key by itself, not with **Save Settings**, and a maintainer or an admin of the repository can use it.

| Control | What it does |
| --- | --- |
| **Save secret** with a key and a value | stores the value under that key, or replaces the value of a key that exists. The value is never shown again |
| **Remove** | deletes the key after you confirm |

Each key shows **On its way to the cluster…**, **Set**, **Being removed…** or **Failed** with the reason. An agent gets a key only when its agent file names it. See [Pass secrets to agents](/lore/run/agent-secrets/).

### This repository is onboarded

The button shows only while the repository is not onboarded. An administrator uses it for a repository set up by hand. See [When onboarding fails](/lore/run/onboard/#when-onboarding-fails).

## Buttons outside the Settings tab

| Button | Where | What it does |
| --- | --- | --- |
| **Update setup** | the home page, when an onboarded repository's ingest or spec-impact workflow is missing or stale | onboards those repositories again. Needs admin on each |
| **Update workflows** | a repository's overview page, while its ingest workflow is missing or stale | opens the "Update Lore workflows" pull request now. Needs write access |

Both are described in [Keep Lore's workflows current](/lore/run/onboard/#keep-lores-workflows-current).

## The organization's Settings page

The page is at `/settings`. Each card has its own save button.

| Card | Setting | What it does | Default |
| --- | --- | --- | --- |
| Appearance | Theme | a theme family (Lore, Elegant, Retro, Classic) and Light, Dark or Auto, which follows the operating system. Stored in this browser only | Auto |
| GitHub | Install on another account | lists the GitHub accounts the App is installed on, each Installed, Suspended or Not connected, with what the App's permissions and webhook check found. The link installs the App on another account | none |
| Platform | Lore API URL | the public address of lore-api, shown in the Developer install command | empty |
| Pack | Sync now | shown only when the install reads a pack. The last sync's commit, counts of agents, lines, extras and skills, its error, and each refused file with its reason. **Sync now** applies the pack again. See [Pack layout reference](/lore/packs/layout/) | hidden |
| Slack people | GitHub login and Slack user id, one pair per line | names people in the daily digest by their Slack name. People are matched by their commit email first, and a line here wins over that match | empty |
| Sign-in session | Session length | how long a person stays signed in to the web UI before GitHub is asked again: 8 hours, 1 day, 7 days or 30 days. A new length applies from each person's next sign-in. Someone removed from the GitHub organization keeps access until their session ends | 8 hours |
| Context builder | Provider and Model | the model that writes the context block for `lore_assemble_context` calls that name the `lore-v2` backend. Providers are Off, Vertex (Gemini), Anthropic (Claude) and OpenAI-compatible. Off leaves those calls on the template assembly | Vertex preselected, `gemini-4-hydrogen` as the model hint |
| Developer install | the command | the commands a developer runs to install Lore's Claude Code setup, with the Lore API URL filled in, and a copy button | |

The Platform card also shows the number of onboarded repositories, all tasks and today's tasks.
