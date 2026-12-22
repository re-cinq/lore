---
title: Pass secrets to agents
description: Give an agent the tokens it needs for its work, such as a private package registry's, in three steps.
sidebar:
  order: 6
---

An agent that installs your repository's dependencies or runs its tests may need a credential: a token for a private npm registry, a database password, a license key. This guide shows how to give it one, or several.

When you are done, the agent has each secret as an environment variable, such as `NPM_TOKEN`.

## What you need

- The maintain or admin role on the repository, on GitHub.
- The right to merge to the repository.
- Lore at the release that first carries this page, or later. If you upgraded to it with Helm or Flux, do [the one-time upgrade step](#if-you-upgraded-lore) first.

The examples use two secrets, an npm token and a license key. Put your own names in their place.

## Step 1: Add the secrets in Lore

1. Open the repository in Lore and go to its **Settings** tab.
2. Scroll to the **Agent secrets** card.
3. Under **Key**, type a short name you choose for the secret, such as `npm-token`. A key takes letters, digits, `-`, `_` and `.`.
4. Under **Value**, paste the secret.
5. Click **Save secret**.

The key appears in the card's list as **On its way to the cluster…**, and a few seconds later as **Set**. Repeat this for each secret, such as `license-key`.

Lore shows a value to no one after you save it, you included. To change a value, save the same key again with the new value.

## Step 2: Name the secrets in the agent file

In your repository, create the file `.lore/agents/<agent>.md` for the agent that needs the secrets. For the agent that writes the code of a ticket, that is `.lore/agents/loop-tdd-round.md`:

```markdown
---
config:
  secrets:
    - name: NPM_TOKEN
      ref: npm-token
    - name: LICENSE_KEY
      ref: license-key
---
```

Each entry has two fields:

| Field  | What to write                                                |
| ------ | ------------------------------------------------------------ |
| `name` | the environment variable the agent gets, such as `NPM_TOKEN` |
| `ref`  | the key you chose in step 1, such as `npm-token`             |

List one entry for each secret the agent needs. If the file already exists, add `secrets` under its `config`. The file changes nothing else about the agent, see [Change an agent for one repository](/lore/repository-packs/agents/).

Merge the file to the repository's default branch. Lore picks it up on that push.

### Which agents need it

An agent gets only the secrets its own file names. Give them to each agent that installs dependencies or runs tests:

| Agent             | What it does                           | File                              |
| ----------------- | -------------------------------------- | --------------------------------- |
| `loop-tdd-round`  | writes the code and tests of a ticket  | `.lore/agents/loop-tdd-round.md`  |
| `loop-fix-ci`     | repairs a pull request whose CI is red | `.lore/agents/loop-fix-ci.md`     |
| `loop-fix-review` | changes the code after a review        | `.lore/agents/loop-fix-review.md` |

Use the same content in each file. An agent that only reads, such as a reviewer, usually needs none.

## Step 3: Use the variables

The agent and every command it runs see the variables. For a private npm registry, add this line to the repository's `.npmrc`:

```ini
//registry.npmjs.org/:_authToken=${NPM_TOKEN}
```

npm fills in `${NPM_TOKEN}` when it runs. The file holds no token, so you can commit it.

## Check that it works

1. Open the repository's **Agents** tab in Lore. The **Last sync of .lore** card shows the commit you merged and no refused file. On the agent's row, under **Where each value comes from**, `config.secrets` links to your file.
2. Start a run that uses the agent. With the implementation loop switched on, a `priority:` label on a ticket does that.
3. Open the run. The step that needed the secret, such as `npm ci`, now succeeds in its transcript.

## Change it later

All of this is on the **Agent secrets** card.

- **Change a value:** save the same key again with the new value.
- **Add a secret:** save a new key. Then add its entry to the agent file, as in step 2.
- **Remove a secret:** take its entry out of the agent file first and merge that. Then click **Remove** beside the key, and confirm.

A changed value reaches the next run. A run that is already going keeps the old one.

## Good to know

- **Secrets belong to one repository.** A repository's agents read only that repository's secrets. They cannot read another repository's, or the model's key.
- **Every key you name must exist.** If an agent file names a key that is not set, the agent does not start.
- **Each change is recorded.** Lore's audit log holds who set or removed which key, and never a value.
- **Lore keeps no copy of a value.** It is encrypted for your cluster before it is stored for delivery, and only the cluster can read it.
- **A value that is no secret** goes under `config.env` in the agent file, not in the Secret.
- **For every repository at once:** an agent file in the [organization pack](/lore/packs/layout/) takes the same `config.secrets`. Then every repository whose runs use that agent needs those keys on its own **Agent secrets** card.
- **A registry on a private address** needs a rule under `floor.agentNetworkPolicy.extraEgress` in your values file. Agents reach only public addresses on port 443 otherwise.

## Keep secrets safe

An agent can read its whole environment. So can every command it runs and every dependency it installs. A value can end up in the agent's output, which Lore stores with the run.

- Give an agent only the secrets its work needs.
- Use tokens that can do little: read-only, for one registry, short-lived where possible.
- Never give an agent a token that can publish packages, deploy, or administer anything.
- Anyone who can merge to the repository can name any of its keys in an agent file. Add only secrets that agents may use.

## When it does not work

| What you see | Why | What to do |
| --- | --- | --- |
| The card says only a maintainer or an admin can see and set the secrets | you have neither the maintain nor the admin role on the repository on GitHub | ask a maintainer or an admin of the repository |
| The card says no cluster can take a secret right now | the cluster that runs the agents is not connected at the moment | try again in a minute. If it stays, ask whoever runs your Lore install |
| The card says secrets cannot be set from Lore on this install | the install is older than this page | upgrade Lore |
| A key shows **Failed** and says the Secret was made outside the floor | the repository's Secret was created by hand before, with `kubectl` | see [If you created the Secret by hand](#if-you-created-the-secret-by-hand) |
| The agent never starts and its step fails | the agent file names a key that is not set | compare the keys on the card with the agent file |
| The variable is empty or has the old value | the run started before you saved the secret | start the run again |
| The agent file is refused on the **Agents** tab | a `name` that is no environment variable name, an entry without a `ref`, a field other than `name` and `ref`, or two entries with the same `name` | fix the file. The **Last sync of .lore** card shows the reason |
| The step fails and its error names an unknown field, `spec.secrets[0].secret` | Lore was upgraded and the one-time step was not done | do [the one-time upgrade step](#if-you-upgraded-lore) |
| A run that belongs to no repository cannot start the agent | there is no repository whose secrets could be read | name secrets only on agents that run for a repository |

## If you upgraded Lore

A new install needs nothing here. An install that was upgraded to this release needs new custom resource definitions, once. What to do depends on how you deploy Lore:

| You deploy with | What to do |
| --- | --- |
| Argo CD | nothing. The sync applies them |
| Helm | run the command below once |
| Flux | set `spec.upgrade.crds: CreateReplace` on the `HelmRelease`, or run the command below once |

```bash
helm show crds oci://ghcr.io/re-cinq/charts/lore-install | kubectl apply --server-side -f -
```

To check that the cluster has them:

```bash
kubectl get crd agents.agents.re-cinq.com -o jsonpath='{.spec.versions[0].schema.openAPIV3Schema.properties.spec.properties.secrets.items.properties.secret.type}'
```

It prints `string` when they are in place, and nothing when they are not.

Until then, agents that name no secret run as before, and a run whose agent names one fails. It never reads a secret from anywhere else.

## If you created the Secret by hand

An earlier version of this page had you create the repository's Kubernetes Secret with `kubectl`. Lore changes only Secrets it made itself, so a key you save on the card for such a repository shows **Failed**.

Whoever has `kubectl` access to the cluster deletes that Secret once. The card shows its name in the failure. Then save each key again on the card.

```bash
kubectl -n lore-floor delete secret agent-secrets-acme-shop-c566806a55dcd4dd
```

`lore-floor` is the namespace agents run in on an install from Lore's chart.

## Reference

Each repository's secrets are kept in one Kubernetes Secret in the namespace its agents run in, named `agent-secrets-<owner>-<name>-<hash>`. Lore decides the name, creates the Secret on the first save, and is the only one that changes it.

The full specification of `config.secrets`, and of how a value travels from the card to the cluster, is in the floor's [agent file specification](https://re-cinq.github.io/floor/specs/agent-file/).
