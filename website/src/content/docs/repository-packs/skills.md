---
title: Give a repository its own skills
description: Replace a catalogue skill for one repository's runs, or add a skill of its own, in .lore/skills, and how an agent pod of that repository gets it.
sidebar:
  order: 3
  label: Skills
---

A file `.lore/skills/<name>.md` is a catalogue skill of the repository. It has the format of the organization pack's skills, described in [Skills](/lore/packs/layout/#skills): optional frontmatter with `description` and `model`, a `# Title` heading, the skill's text, and a help block.

```markdown
---
description: How acme/widgets names database migrations.
---
# Migrations in acme/widgets

Name a migration NNNN_verb_object.sql. Never edit a migration that has merged.

<!-- lore-help:begin -->
**Summary.** How acme/widgets names database migrations.
**Usage:** `/acme-migrations`
<!-- lore-help:end -->
```

| Rule | Otherwise |
| --- | --- |
| The file is `<name>.md` | a `.yml` or `.yaml` file there is refused |
| The name is lower-case letters, digits and hyphens | refused |
| The help block holds a `**Summary.**` line and a `**Usage:**` line | refused |
| The name is not `lore-context`, `legacy-characterize` or `tdd-loop` | refused, naming the skill |

The three names in the last row are built into the image of Lore's MCP gateway, which serves its own copy before any catalogue skill. A repository cannot replace them, so choose another name.

## Replace a skill or add one

- A file named like a skill of Lore's catalogue or of the organization pack replaces that skill for the repository's runs. Every agent that already lists the skill gets the repository's text in that repository.
- Any other name adds a skill of the repository's own. No agent lists it yet: an agent gets it once its `config.skills` names it.

To give a shipped agent the new skill, override the agent and list every skill it should have, because `config.skills` replaces the inherited list whole:

```markdown
---
config:
  skills:
    - lore-context
    - tdd-loop
    - legacy-characterize
    - testing
    - front-end-testing
    - react-testing
    - typescript-strict
    - acme-migrations
---
```

Save this as `.lore/agents/loop-tdd-round.md` to add `acme-migrations` to the implementation loop's coding rounds. The repository's **Agents** tab shows the list the agent has now.

## How a run gets the repository's skill

An agent pod downloads the skills its agent lists from Lore's MCP gateway when it starts. It sends the token of its run. The gateway checks that token with the floor and asks lore-api for the skill as that run, and lore-api takes the repository from the verified token alone. The run gets the repository's skill when the repository has one under that name, and the organization's otherwise. A request with no token, or a token that does not verify, gets the organization's skill.

A repository's skill is never served to a run of another repository. It is also not installed on developer machines: the local skills sync installs the organization's catalogue only.

## Changing and removing a skill

Each apply writes a skill only when its file changed. Removing the file removes the repository's skill, and its runs get the organization's skill of that name again, if there is one. A file refused now keeps the skill the last apply wrote.
