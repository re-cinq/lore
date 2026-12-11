---
title: What Lore is
description: Lore as a software factory. What goes in, what comes out, the words it uses, the loops a repository switches on, and the parts of an install.
sidebar:
  order: 1
---

Lore is a software factory. It takes the tickets and plans of your repositories and turns them into reviewed pull requests. It runs on your own Kubernetes cluster and works through GitHub.

## What goes in and what comes out

- **A ticket goes in.** A ticket is an issue in the repository's backlog with a priority label.
- **Or a plan goes in.** A plan is a feature that people and a planning agent write together. When it is approved, Lore files its tasks as tickets.
- **Agents do the work.** They write the tests and the code, open a pull request, fix what CI reports and keep the branch up to date with main.
- **Every pull request is reviewed.** Lore reviews it when it opens and again on every push, and answers a reviewer's request for changes.
- **A reviewed pull request comes out.** A person merges it, or Lore does where the repository has switched that on.

## The words

| Word | What it means |
| --- | --- |
| Assembly line | the steps a piece of work goes through, for example from a ticket to a pull request that is ready to merge. See [assembly line](https://re-cinq.github.io/floor/concepts/assembly-line/) |
| Station | one step of an assembly line. An agent works some stations, a fixed script works others, and some wait for a person. See [station](https://re-cinq.github.io/floor/concepts/station/) |
| Run | one execution of an assembly line. See [run](https://re-cinq.github.io/floor/concepts/assembly-run/) |
| Visit | one pass of a run through a station. See the [floor glossary](https://re-cinq.github.io/floor/concepts/glossary/) |
| Agent | a coding model, Claude or Gemini, run with a prompt at a station, in a pod of its own that the [ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/concepts/overview/) starts |
| The floor | the engine that runs the assembly lines and starts each agent. It is a project of its own: [the floor](https://re-cinq.github.io/floor/start/what-is-floor/) |
| Loop | an assembly line a repository switches on, which then runs by itself |

## The loops

Each repository switches its loops on and off on its Loops tab.

| Loop | What it does |
| --- | --- |
| Implementation | works the repository's tickets one at a time and opens a pull request for each |
| Code review | reviews every pull request when it opens and on every push, and answers a request for changes |
| Auto merge | approves and merges a pull request once it is green, reviewed and has no open review thread |
| Spec tickets | splits a merged spec into a user story and task tickets for the implementation loop |
| Spec upkeep | once a week, fixes spec statements that drifted from the code or have no test link, in one pull request |
| Issue triage | labels, reproduces, splits or closes the issues marked for triage |
| Daily digest | posts what moved on the repository to its Slack channel |

## Shared context

Agents do not start from nothing. Lore ingests each repository's specs, architecture decisions and conventions on every push to its main branch, and keeps what earlier runs and sessions learned as memory. An agent asks for the context of its task and gets one ordered block.

Your developers get the same context. Their own Claude Code sessions connect to Lore and read the conventions, decisions and memory the agents read.

## The parts of an install

| Part | What it does |
| --- | --- |
| Lore API | the HTTP API everything else calls, the sign-in, and the door for GitHub's webhooks |
| Web UI | the pages people use: repositories, runs, loops, plans and settings |
| Stations | the fixed steps of the assembly lines, such as opening a pull request or waiting for CI |
| MCP gateway | the address agent pods call to read and write Lore's context |
| The floor | runs the assembly lines and starts each agent in its own pod |
| Dgraph | the traceability graph: which tests and code each spec statement links to |
| Two PostgreSQL databases | one for Lore and one for the floor, from the `lore-databases` chart or your own |
| Utopia | a knowledge graph of your specs and decisions. It is optional and off by default. Without it, agents and developers get their context from Lore's own store. With it, context is read from Utopia unless a repository's settings name another store |

## What it needs from outside

- **GitHub.** Lore acts through a GitHub App on your organization, and people sign in through it. GitHub decides which repositories a person can open.
- **A model endpoint.** Anthropic, Vertex AI or Microsoft Foundry.
- **An ingress controller.** Any one works.

Lore calls out only to GitHub and to your model endpoint.

## Where to go next

- [Connect Claude Code to Lore](/lore/use/connect-claude-code/) to get this context in your own sessions.
- [Hand work to the implementation loop](/lore/use/implementation-loop/) to turn a GitHub issue into a pull request.
- [Plan a feature](/lore/use/plan-a-feature/) to write a feature with the planning agent.
- [Pick your case](/lore/install/) to install it with Helm.
- [Upgrades](/lore/upgrade/) when a new release is out.
- [One install for several organizations](/lore/organizations/overview/) if your company has more than one GitHub organization.
- [How Argo CD deploys Lore](/lore/argo-cd/how-it-works/) if Argo CD deploys your cluster.
