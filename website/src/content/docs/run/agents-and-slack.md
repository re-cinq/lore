---
title: Agents and Slack
description: Check that every agent runs where it should, change an agent for the whole organization or one repository, and connect Slack.
sidebar:
  order: 5
---

This page is for the person who runs a Lore install. It covers two jobs: keeping the agents healthy and edited where you want them, and connecting a Slack workspace.

## Agents live on the floor

An agent is a prompt with its settings (model, image, timeout, MCP servers). Lore keeps every agent definition on [the floor](https://re-cinq.github.io/floor/concepts/agent-definition/), which pushes each new version to every cluster. The [ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/concepts/overview/) on each cluster then runs the agent in a pod of its own.

Lore ships a default for every agent it uses. On boot it writes an agent to the floor only when the floor holds none of that name, so a deploy never overwrites an agent you saved.

## Check that agents run everywhere

**Agents** in the sidebar (`/agents`) lists every agent definition. Each card has a dot:

| Dot | Meaning | Tooltip |
| --- | --- | --- |
| Green | every cluster holds the agent's latest version | "On every cluster:" and the clusters |
| Yellow | some clusters hold an older version or none yet | "Not live everywhere yet", then the clusters under Latest, Older version and None |
| Red | no cluster holds it yet | "On no cluster yet" |
| Red | the agent names a model no cluster can run | starts with "Model `<id>` is not available on any cluster" |

A model is unavailable when the model catalogs of the live clusters show that no key a cluster holds lists it, or, on Microsoft Foundry, no deployment answers to it. Change the agent's model, or add the key or deployment to the cluster.

The agent form's model picker marks such a model "not listed on any cluster". It does so only when the catalogs are verified. When they cannot tell (the catalog is off, has not refreshed yet, or a key could not be read), nothing is marked and nothing is blocked.

To see one cluster's catalog:

```bash
kubectl get mc default -n <agents namespace> -o yaml
```

The agents namespace is the namespace the floor's release runs agents in. What the catalog holds is described in the subsystem's [ModelCatalog reference](https://re-cinq.github.io/ai-agent-subsystem/reference/crd-modelcatalog/).

## Change an agent

| Change it for | Where | Who | What happens |
| --- | --- | --- | --- |
| The whole organization | the organization pack's agent file, in the repository `LORE_PACK_REPO` names | whoever merges to the pack | Lore applies it on the next sync and saves a new version on the floor. The next visit of every repository that has no override of its own runs it. An install with no pack runs the agents Lore ships. See [Pack layout reference](/lore/packs/layout/) |
| One repository | the repository's **Agents** tab | `admin` scope and admin on the repository in GitHub | saves the repository's override on the floor. Only that repository's runs use it. Removing the override makes the organization default apply again |
| One repository, from its own code | a `.lore/agents/` file on the repository's default branch | whoever merges to the repository | Lore writes it as the repository's override on the next push. See [Change an agent for one repository](/lore/repository-packs/agents/) |

The `/agents` page lists the organization's agents and has no Edit link, and `PUT` and `DELETE /api/agent-definitions/{name}` answer `410`: an organization default changes in the pack. See [Pack layout reference](/lore/packs/layout/#agents-and-skills-the-pack-manages-are-read-only).

The agent form has a checkbox, "Adjust skill models to this agent's model", on by default. With it on, a skill that names a model of another vendor's CLI runs on the agent's own model instead.

## A custom image needs a second approval

On a repository's Agents tab, changing the field "Execution image (security-gated)" needs two keys:

1. The `admin` scope and admin on the repository, as for any change on the Agents tab.
2. An open pull request in that repository, labelled `dark-factory-approval` by a person who is a CODEOWNER of the repository's `CLAUDE.md`, or approved in review by one. Give it in the field "Approval PR (only when changing the image)", as `owner/repo#123`.

The pull request must still be open when you save. A merged or closed one is refused, so one approval cannot authorize changes forever. A CODEOWNERS entry that names a team rather than a person is refused, because Lore does not resolve team membership for this check. Lore records the pull request and the approver with the change.

A repository's **Base image** setting (on its Settings tab) chooses among the images the platform approves and needs no second key. See [Settings](/lore/run/settings/#general).

## Connect Slack

Slack gets two things from Lore: each repository's daily digest and its release announcements. People can also retry a failed task from Slack.

### 1. Create the Slack app

Create a Slack app from the manifest [scripts/slack-app-manifest.yaml](https://github.com/re-cinq/lore/blob/main/scripts/slack-app-manifest.yaml). Replace `YOUR_LORE_API_URL` with your lore-api host in its two URLs:

| Manifest entry | URL |
| --- | --- |
| The `/lore` slash command | `https://<api host>/api/webhook/slack` |
| Event subscriptions | `https://<api host>/api/webhook/slack-events` |

The manifest asks for the bot scopes `chat:write`, `commands`, `users:read`, `users:read.email` and `reactions:read`. The two `users:read` scopes let the digest name people by their Slack profile. `reactions:read` lets a person delete a Lore message by reacting to it with the wastebasket emoji.

Install the app in your workspace and copy its signing secret and its bot token.

### 2. Give them to the install

Set both in the values of the `lore-install` chart and upgrade:

```yaml
secrets:
  slack:
    signingSecret: "<signing secret>"
    botToken: "xoxb-..."
```

Set both or neither. The chart writes the Secret `lore-slack-credentials` in the `lore-api` namespace and `lore-stations-slack` (key `bot-token`) in the `lore-stations` namespace. With `secrets.create: false`, create those Secrets yourself. The other values are on [Chart values](/lore/install/chart-values/).

### 3. Map a channel to each repository

On the repository's Settings tab, set **Slack Channel ID** to the channel's id (it starts with `C`), and save. Then invite the bot to that channel. A repository without a channel id posts nothing.

To name people in the digest by their Slack name, fill **Slack people** on the organization's Settings page. See [Settings](/lore/run/settings/#the-organizations-settings-page).

### What the channel receives

| Post | When |
| --- | --- |
| The daily digest | on the days and at the time the repository's Daily digest card sets, while the Daily digest loop is on |
| A release announcement | when the repository is released, with the version and a summary |

### The slash command

`/lore retry <task_id>` retries a failed task and answers with the new task's id. It is the only command. `/lore` with no words shows the usage. Any other text is answered with a note that Lore takes no task from a description, because work starts from a ticket in the repository's backlog.
