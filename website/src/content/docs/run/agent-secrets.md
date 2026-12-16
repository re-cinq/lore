---
title: Pass secrets to agents
description: Give an agent a token it needs for its work, such as a private package registry's, from a Kubernetes Secret kept for its repository, and name it in the agent file.
sidebar:
  order: 6
---

An agent that installs a repository's dependencies or runs its tests may need a credential: a token for a private npm registry, a key for a test database, a license key. This page shows how to give it one.

A secret reaches the agent as an environment variable of its pod. The value lives in a Kubernetes Secret in the cluster and nowhere else. It is never written in an agent file, in Lore or on the floor.

Two people are involved:

| Who | Does what |
| --- | --- |
| Whoever runs the cluster | creates one Secret for the repository and puts the values in it |
| Whoever merges to the repository, or to the organization pack | names the secret in an agent file |

## Before you start

Secrets for agents need the floor 0.21.1 and the agent subsystem v0.23.0, which the `lore-install` chart runs from the release that first carries this page.

An install that was **upgraded** to that release needs one more step. Helm does not change custom resource definitions that are already in the cluster, and the older ones have no place for the name of a repository's Secret. Apply the new ones once:

```bash
helm show crds oci://ghcr.io/re-cinq/charts/lore-install | kubectl apply --server-side -f -
```

Until then a run whose agent names a secret fails when that agent starts. It never falls back to another Secret.

## How it works

1. An agent file lists the secrets the agent needs under `config.secrets`. Each entry is the name of an environment variable and the key that holds its value.
2. When a run of the repository starts that agent, the floor works out the name of the repository's Secret. The agent file cannot choose it.
3. The agent's pod reads each key from that Secret when it starts. Kubernetes does the reading. Lore, the floor and the floor's cluster agent never see a value and need no extra permission.

Each repository has a Secret of its own, so an agent file of one repository cannot read another repository's secrets. No agent file can read `agent-secrets`, which holds the model's key.

## 1. Find the name of the repository's Secret

The Secret is named `agent-secrets-<owner>-<name>-<hash>`.

| Part | What it is |
| --- | --- |
| `<owner>-<name>` | the repository's owner and name in lower case. Every run of characters other than letters and digits becomes one `-`. A long name is cut so the whole Secret name has at most 63 characters |
| `<hash>` | the first 16 hexadecimal characters of the SHA-256 of `<host>/<owner>/<name>` in lower case, where `<host>` is your GitHub host: `github.com`, or the host name of your GitHub Enterprise Server |

The hash is there because two repositories can read the same once their names are made Kubernetes names, such as `acme/my_shop` and `acme/my-shop`.

This prints the hash for `acme/shop` on github.com:

```bash
printf %s 'github.com/acme/shop' | shasum -a 256 | cut -c1-16
```

It prints `c566806a55dcd4dd`, so the Secret is `agent-secrets-acme-shop-c566806a55dcd4dd`. Write the repository in lower case, and use `printf %s`, which adds no line break. On Linux, `sha256sum` takes the place of `shasum -a 256`.

## 2. Create the Secret

Create it in the namespace the agents run in. That is `lore-floor` on an install from Lore's chart.

```bash
read -rs NPM_TOKEN
kubectl -n lore-floor create secret generic agent-secrets-acme-shop-c566806a55dcd4dd \
  --from-literal=npm-token="$NPM_TOKEN"
unset NPM_TOKEN
```

The first command waits for you to paste the value and press Enter, so the value is not kept in your shell history. `kubectl` prints `secret/agent-secrets-acme-shop-c566806a55dcd4dd created`.

A key is a name you choose, such as `npm-token`. One Secret holds every secret of the repository, a key each.

To add a key later, or to change a value:

```bash
read -rs VALUE
kubectl -n lore-floor patch secret agent-secrets-acme-shop-c566806a55dcd4dd --type merge \
  -p "{\"stringData\":{\"npm-token\":\"$VALUE\"}}"
unset VALUE
```

To see which keys the Secret holds, without their values:

```bash
kubectl -n lore-floor describe secret agent-secrets-acme-shop-c566806a55dcd4dd
```

Anything that writes a Kubernetes Secret of that name works as well as `kubectl`. If your secrets live in a store outside the cluster, such as a vault or a cloud secret manager, let the tool you already use to sync Secrets into the cluster write this one.

## 3. Name the secret in the agent file

Add `config.secrets` to the agent that needs it. For one repository, that is a file in its `.lore/agents/` folder, named after the agent:

```markdown
---
config:
  secrets:
    - name: NPM_TOKEN
      ref: npm-token
---
```

| Field | What it is |
| --- | --- |
| `name` | the environment variable the agent gets. Letters, digits and `_`, not starting with a digit |
| `ref` | the key in the repository's Secret that holds the value |

This file, `.lore/agents/loop-tdd-round.md`, changes nothing else about the agent: a file holds only what it changes, and the other `config` keys still come from the layers below. See [Change an agent for one repository](/lore/repository-packs/agents/).

Give the secret to each agent that needs it. The agents that install dependencies and run tests are the ones that write and repair code, for example `loop-tdd-round` and `loop-fix-ci` of the implementation loop. An agent that only reads, such as a reviewer, usually needs none.

Lore applies the file on the next push to the repository's default branch. The next run of that agent gets the variable.

### In the organization pack

An agent file of the [organization pack](/lore/packs/layout/) takes the same `config.secrets`. It then holds for every repository that has no override of its own.

Every repository whose runs use that agent then needs its own Secret with that key. A repository without it cannot start the agent. Name a secret in the pack only when every repository has it.

## Use the variable

The agent's shell and every command it runs see the variable. For a private npm registry, the repository's `.npmrc` reads it:

```ini
//registry.npmjs.org/:_authToken=${NPM_TOKEN}
```

npm fills in `${NPM_TOKEN}` from the environment, so the file holds no token and is safe to commit. Your CI can set the same variable from its own secret store.

Agent pods reach only public addresses on port 443. A registry on a private address needs a rule under `floor.agentNetworkPolicy.extraEgress` in your values file.

## When it does not work

| What you see | Why | What to do |
| --- | --- | --- |
| The agent's pod never starts and the visit fails | the Secret does not exist in the agents' namespace, or it has no such key | check the name against step 1 and the keys with `kubectl describe secret` |
| The variable is empty or old | the pod started before you changed the Secret | start the run again. A pod reads its secrets once, when it starts |
| The agent file is refused on the repository's **Agents** tab | a `name` that is no environment variable name, an entry without a `ref`, or two entries of one `name` | fix the file. The **Last sync of .lore** card shows the reason |
| The visit fails and its error names an unknown field, `spec.secrets[0].secret` | the cluster's custom resource definitions are older than the agent subsystem v0.23.0 | apply the new ones, see [Before you start](#before-you-start) |
| The visit fails with `this cluster runs ai-agent-subsystem …, which reads every secret from agent-secrets` | the cluster's agent subsystem is older than v0.23.0, or its version cannot be read | upgrade Lore, or the subsystem where you run it yourself |
| A run that has no repository cannot start the agent | there is no repository whose Secret could be read | name secrets only on agents that run for a repository |

## What an agent can do with a secret

An agent can read its whole environment, and so can any command it runs or any dependency it installs. It can print a value into its output, which Lore stores with the run.

- Give an agent only the secrets its work needs.
- Prefer a token that can do little: read-only, for one registry or one scope, and short-lived where the provider allows it.
- Never give an agent a token that can publish packages, deploy, or administer anything.

Anyone who can merge to the repository's default branch can change its agent files, and so can name any key of the repository's own Secret. Put in that Secret only what the repository's agents may use.

A plain value that is no secret, such as a registry address, goes under `config.env` in the agent file instead.

The full specification of `config.secrets` is in the floor's [agent file specification](https://re-cinq.github.io/floor/specs/agent-file/).
