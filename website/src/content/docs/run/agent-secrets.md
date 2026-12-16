---
title: Pass secrets to agents
description: Give an agent the tokens it needs for its work, such as a private package registry's, in four steps.
sidebar:
  order: 6
---

An agent that installs your repository's dependencies or runs its tests may need a credential: a token for a private npm registry, a database password, a license key. This guide shows how to give it one, or several.

When you are done, the agent has each secret as an environment variable, such as `NPM_TOKEN`.

## What you need

- `kubectl` access to the cluster Lore runs in.
- The right to merge to the repository.
- Lore at the release that first carries this page, or later. If you upgraded to it with Helm or Flux, do [the one-time upgrade step](#if-you-upgraded-lore) first.

The examples use the repository `acme/shop` and two secrets, an npm token and a license key. Put your own names in their place.

## Step 1: Get the name of your repository's Secret

Each repository has one Kubernetes Secret, and Lore decides its name. Print it:

```bash
REPO=acme/shop      # your repository, as owner/name
HOST=github.com     # your GitHub host

FULL=$(printf %s "$HOST/$REPO" | tr '[:upper:]' '[:lower:]')
HASH=$(printf %s "$FULL" | shasum -a 256 | cut -c1-16)
SLUG=$(printf %s "${FULL#*/}" | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-32 | sed -E 's/-+$//')
echo "agent-secrets-$SLUG-$HASH"
```

For `acme/shop` on `github.com` it prints:

```
agent-secrets-acme-shop-c566806a55dcd4dd
```

Copy the name it prints for your repository. You need it in step 2.

On Linux, write `sha256sum` in place of `shasum -a 256`.

## Step 2: Create the Secret

Put every secret of the repository into that one Secret. Each gets a key, a short name you choose, such as `npm-token`.

```bash
read -rs NPM_TOKEN
read -rs LICENSE_KEY

kubectl -n lore-floor create secret generic agent-secrets-acme-shop-c566806a55dcd4dd \
  --from-literal=npm-token="$NPM_TOKEN" \
  --from-literal=license-key="$LICENSE_KEY"

unset NPM_TOKEN LICENSE_KEY
```

Each `read -rs` waits for you to paste one value and press Enter. Nothing shows while you paste, and the value stays out of your shell history.

`kubectl` answers:

```
secret/agent-secrets-acme-shop-c566806a55dcd4dd created
```

For one secret, keep one `read` line and one `--from-literal` line. For more, add a line of each.

`lore-floor` is the namespace agents run in on an install from Lore's chart. If you run the floor from its own chart, use the namespace its `clusterAgent.agentsNamespace` value names.

## Step 3: Name the secrets in the agent file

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
| `ref`  | the key you chose in step 2, such as `npm-token`             |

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

## Step 4: Use the variables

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

**Add a secret, or change a value:**

```bash
read -rs VALUE
kubectl -n lore-floor patch secret agent-secrets-acme-shop-c566806a55dcd4dd --type merge \
  -p "{\"stringData\":{\"npm-token\":\"$VALUE\"}}"
unset VALUE
```

Write the key you want to add or change in place of `npm-token`. For a new key, also add its entry to the agent file, as in step 3.

A changed value reaches the next run. A run that is already going keeps the old one.

**See which keys the Secret holds,** without their values:

```bash
kubectl -n lore-floor describe secret agent-secrets-acme-shop-c566806a55dcd4dd
```

**Remove a secret:** take its entry out of the agent file first and merge that. Then remove the key from the Secret.

## Good to know

- **One Secret for each repository.** A repository's agents read only that repository's Secret. They cannot read another repository's, or the one that holds the model's key.
- **Every key you name must exist.** If an agent file names a key the Secret does not hold, the agent does not start.
- **Your secret store works too.** If your secrets live in a vault or a cloud secret manager, let the tool you already use to sync Secrets into the cluster write this one, under the name from step 1.
- **A value that is no secret** goes under `config.env` in the agent file, not in the Secret.
- **For every repository at once:** an agent file in the [organization pack](/lore/packs/layout/) takes the same `config.secrets`. Then every repository whose runs use that agent needs its own Secret with those keys.
- **A registry on a private address** needs a rule under `floor.agentNetworkPolicy.extraEgress` in your values file. Agents reach only public addresses on port 443 otherwise.

## Keep secrets safe

An agent can read its whole environment. So can every command it runs and every dependency it installs. A value can end up in the agent's output, which Lore stores with the run.

- Give an agent only the secrets its work needs.
- Use tokens that can do little: read-only, for one registry, short-lived where possible.
- Never give an agent a token that can publish packages, deploy, or administer anything.
- Anyone who can merge to the repository can name any key of its Secret in an agent file. Put in the Secret only what agents may use.

## When it does not work

| What you see | Why | What to do |
| --- | --- | --- |
| The agent never starts and its step fails | the Secret is missing, has another name, is in another namespace, or lacks a key the agent file names | print the name again (step 1) and compare the keys (`kubectl describe secret`) with the agent file |
| The variable is empty or has the old value | the run started before you changed the Secret | start the run again |
| The agent file is refused on the **Agents** tab | a `name` that is no environment variable name, an entry without a `ref`, a field other than `name` and `ref`, or two entries with the same `name` | fix the file. The **Last sync of .lore** card shows the reason |
| The step fails and its error names an unknown field, `spec.secrets[0].secret` | Lore was upgraded and the one-time step was not done | do [the one-time upgrade step](#if-you-upgraded-lore) |
| The step fails with `this cluster runs ai-agent-subsystem …, which reads every secret from agent-secrets` | the cluster runs an older agent subsystem | upgrade Lore to the release that first carries this page |
| A run that belongs to no repository cannot start the agent | there is no repository whose Secret could be read | name secrets only on agents that run for a repository |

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

## Reference

The Secret's name is `agent-secrets-<owner>-<name>-<hash>`: the repository's owner and name in lower case, every run of characters other than letters and digits as one `-`, cut to 32 characters, then the first 16 hexadecimal characters of the SHA-256 of `<host>/<owner>/<name>` in lower case. The command in step 1 does exactly this.

The full specification of `config.secrets` is in the floor's [agent file specification](https://re-cinq.github.io/floor/specs/agent-file/).
