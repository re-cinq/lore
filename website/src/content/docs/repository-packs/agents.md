---
title: Change an agent for one repository
description: Override a shipped or organization agent in .lore/agents, extend its prompt, or add an agent of the repository's own, and read on the Agents tab which layer set each value.
sidebar:
  order: 2
  label: Agents
---

An agent file in `.lore/agents/` changes an agent for the repository's runs. It has the format of an [agent file](https://re-cinq.github.io/floor/specs/agent-file/): frontmatter for the settings, and a body for the prompt.

## Override an agent

Name the file after an agent the layers below supply, for example `.lore/agents/code-review.md`. The file holds only what it changes:

```markdown
---
model: claude-opus-5-5
timeout_minutes: 40
---
```

| What the file holds | What the repository's runs get |
| --- | --- |
| a setting in the frontmatter | that value |
| no such setting | the value of the layers below |
| a body | the body as the whole prompt |
| no body | the prompt of the layers below |
| a key under `config` | that key's value. Other `config` keys come from below |

`config` is merged one key at a time, and each key's value is replaced whole. A file that sets `config.env` replaces the whole inherited `env` map and keeps the inherited `config.skills`. A file that sets `config.skills` replaces the whole list, so list every skill the agent should keep.

The file may set any field an organization pack agent file may set: `model`, [`model_fallback`](/lore/packs/layout/#a-fallback-model), `image`, `timeout_minutes`, `prices` and `config`, with `config.mcp_servers`, `config.env` and `config.secrets` among them, and Lore's own keys `execution_mode` and `review_required`. An unknown key is refused, so a misspelt `modle:` shows instead of doing nothing. A `config` the floor would not store is refused too, such as an MCP server with both `visit_token` and `headers_secret`. A file with no frontmatter block is refused.

## Append to an agent's prompt

`.lore/agents/<name>.extra.md` adds its text after the prompt of the layers below and sets nothing else:

```markdown
Check that every new HTTP handler has a test for a malformed request body.
```

The extension follows the prompt below it: when Lore or the organization pack changes that prompt, the next apply writes the repository's prompt again with the text appended. A full `<name>.md` replaces the prompt, and you own it from then on.

One file sets an agent. An `.extra.md` beside a `<name>.md` for the same agent is refused, and so is an `.extra.md` for an agent nothing below supplies.

## Add an agent of the repository's own

A file whose name no layer below supplies is a new agent of the repository. It has nothing to inherit, so it needs a prompt, an `image` and `timeout_minutes`:

```markdown
---
image: ${LORE_AGENT_IMAGE}
timeout_minutes: 20
---
Read the open issues labelled bug and group them by the component they name.
```

Only the repository's own lines can name a new agent. It reaches the floor with the first line that names it, as `<owner>-<repo>-<name>`. A new agent no line names is recorded and nothing else. See [Lines](/lore/repository-packs/lines/).

## Give an agent a secret

`config.secrets` gives the agent a token as an environment variable, read from a Kubernetes Secret kept for this repository:

```markdown
---
config:
  secrets:
    - name: NPM_TOKEN
      ref: npm-token
---
```

The file names the variable and the key. It cannot name the Secret, so it reaches only this repository's own. A maintainer or an admin of the repository adds the key first, on the repository's Settings page under **Agent secrets**. See [Pass secrets to agents](/lore/run/agent-secrets/).

## Lore's own values

A new agent needs the agent image, and to reach Lore it needs the address of Lore's MCP gateway and of its skills. Those depend on the install and change with each release, so don't write them out. Name them, and Lore fills in its own values when it applies the file:

| Name | What Lore fills in |
| --- | --- |
| `${LORE_AGENT_IMAGE}` | the agent image of this Lore release |
| `${LORE_MCP_URL}` | the address of Lore's MCP gateway |
| `${LORE_SKILLS_URL}` | the address the agent's skills are downloaded from |
| `${LORE_COMMIT_AUTHOR_NAME}` | the name Lore's commits carry |
| `${LORE_COMMIT_AUTHOR_EMAIL}` | the email address Lore's commits carry |

A new agent that reads Lore's context and gets its skills the way the shipped agents do:

```markdown
---
image: ${LORE_AGENT_IMAGE}
timeout_minutes: 20
config:
  skills:
    - sandbox-pricing
  skills_source: ${LORE_SKILLS_URL}
  mcp_servers:
    - name: lore
      transport: http
      url: ${LORE_MCP_URL}
      visit_token: { audience: lore, scopes: [context:read] }
---
Answer the question in the issue from the pricing skill.
```

These five names are the only ones a repository's agent file may use. Lore's environment also holds secrets, so any other `${NAME}` in the frontmatter is refused, and so is one of the five that this install does not set. In the body, `${NAME}` is plain text of the prompt and is never filled in. A placeholder that a layer below wrote, such as the shipped agents' `image: ${LORE_AGENT_IMAGE}`, is filled in when you inherit it. A line file refuses any `${NAME}`. In a skill file, `${NAME}` is plain text and is never filled in.

## The file is applied whole

The repository's override holds exactly what its file sets. Each apply replaces the whole override, so a field you delete from the file comes from the layers below again. Deleting the file removes the override, and the agent goes back to what the layers below say.

A change of `image`, `config.mcp_servers`, `config.env` or `config.secrets` needs no approval beyond the pull request. The repository's own branch rules decide who can merge it. Lore reads no branch rule.

An override the floor holds for an agent the folder does not name stays as it is. One for an agent the folder names is replaced on the next apply.

## See where each value comes from

The repository's **Agents** tab shows each agent as the repository's runs get it. Beside each value it names the layer that set it:

| Mark | The value comes from |
| --- | --- |
| Lore | what Lore ships. It has no file |
| organisation pack | the organization pack, linked to the pack's file at the pack's commit |
| organisation | a value saved on the organization's `/agents` page, for an agent no pack supplies |
| repository | the repository, linked to its `.lore/` file at the applied commit. A value the floor holds with no file behind it, or the repository's **Base image** setting, has no file |

The card **Last sync of .lore** shows the commit Lore last applied and when, how many agents, skills and lines the folder supplies, the error of the last apply if it failed, and each refused file with its reason, linked at that commit. A repository Lore has not applied yet says so.
