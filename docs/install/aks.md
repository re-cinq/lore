# Install Lore on Azure AKS

You will have Lore, the floor and the agent subsystem running on an AKS cluster, behind Traefik with certificates from cert-manager, using Microsoft Foundry for models. Utopia, the knowledge graph, is optional: the example values file has it switched on, and step 3 says how to switch it off. Plan on two hours, longer if DNS or Azure permissions are slow.

## Before you start

| You need | Who provides it |
| -------- | --------------- |
| AKS 1.30 or newer (the Traefik chart of step 1 needs it; with another ingress controller, 1.29 for CloudNativePG), Helm 3.10 or newer, `kubectl` with cluster-admin once (the operators install CRDs) | your cloud admin |
| A network plugin that enforces NetworkPolicy (without enforcement the agent pods' egress rules have no effect) | your cloud admin |
| A default StorageClass for ReadWriteOnce volumes | your cloud admin |
| Room for the workloads: 3 nodes of 8 vCPU and 32 GiB for the platform, 2 of the same size for agents (a sizing estimate from requests and limits, not a measurement) | your cloud admin |
| Two to four DNS names for one public IP. Always the UI and the API. Utopia if you keep it on. The MCP gateway only if something outside the cluster has to call it: agent pods use its in-cluster address, so to leave it out delete the `lore-mcp` line under `ingresses` | your cloud admin |
| A GitHub App ([GitHub setup](../github-setup.md)) | your GitHub organization owner |
| A Foundry resource with a chat deployment and an embedding deployment whose model accepts the `dimensions` parameter (Lore asks for 768; `text-embedding-3-small` does, `text-embedding-ada-002` does not), and its key | your cloud admin |

Lore calls out only to GitHub and to your model endpoint. Every signed-in member of your GitHub organization is an administrator in Lore today.

Install with `helm upgrade --install`, as below. The chart generates tokens and database passwords once and reads them back from the cluster on every upgrade. A tool that only renders the chart (`helm template` piped to `kubectl apply`, Argo CD, Flux with a rendered source) cannot read the cluster, so it would generate new ones on each run. A Flux `HelmRelease` does read it: see [Install Lore with Flux](flux.md). With such a tool, set every token in `secrets:` yourself or create the Secrets of the [table](../../deploy/install/README.md) and set `secrets.create: false`, and bring a database of your own instead of the `lore-databases` chart.

## 1. Install the operators

CloudNativePG runs the databases. Traefik is the ingress in this tutorial, and any controller works if it allows request bodies up to 25 MB on the API host (GitHub webhooks) and keeps WebSocket connections open. cert-manager is optional and only issues certificates. The commands install the newest chart of each. The kind trial ran with chart 0.29.2 of CloudNativePG and 42.4.1 of Traefik; add `--version` to pin them.

```bash
helm repo add cnpg https://cloudnative-pg.github.io/charts
helm repo add traefik https://traefik.github.io/charts
helm repo add jetstack https://charts.jetstack.io
helm repo update
helm upgrade --install cnpg cnpg/cloudnative-pg -n cnpg-system --create-namespace --wait
helm upgrade --install traefik traefik/traefik -n traefik --create-namespace \
  --set ingressClass.name=traefik --wait
helm upgrade --install cert-manager jetstack/cert-manager -n cert-manager --create-namespace \
  --set crds.enabled=true --wait
kubectl -n traefik get svc traefik
```

Point your DNS names at the `EXTERNAL-IP` of that Service. For certificates, create an issuer (`<email>` is where Let's Encrypt writes):

```bash
kubectl apply -f - <<'EOF'
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata: { name: letsencrypt-prod }
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: <email>
    privateKeySecretRef: { name: letsencrypt-prod }
    solvers: [{ http01: { ingress: { ingressClassName: traefik } } }]
EOF
kubectl get clusterissuer letsencrypt-prod
```

It shows `READY True`. The chart's NetworkPolicies let the ingress controller reach cert-manager's HTTP-01 solver pods, so this issuer works with them on. Without cert-manager, remove `clusterIssuer` from the values file in step 3 and create a TLS Secret named `<ingress name>-tls` in each namespace yourself.

A certificate you bring yourself must hold the whole chain in the Secret's `tls.crt`, your host's certificate followed by every intermediate, not only your host's certificate. Browsers fill in a missing intermediate on their own, so every page can work while GitHub refuses every webhook delivery with a certificate error. Create each Secret from the full-chain file your certificate authority gives you (`fullchain.pem` from Let's Encrypt), with the key beside it:

```bash
kubectl -n <namespace> create secret tls <ingress name>-tls --cert=fullchain.pem --key=privkey.pem
```

Check what a client that does not fill in intermediates sees, for every host:

```bash
openssl s_client -connect <api host>:443 -servername <api host> </dev/null 2>&1 | grep 'Verify return code'
```

It answers `Verify return code: 0 (ok)`. Counting certificates is not enough: Let's Encrypt's newer intermediates (`YR1`, `YR2`) are signed by `ISRG Root YR`, which most trust stores do not hold yet, so the chain needs three certificates, your host's, the intermediate, and `Root YR` cross-signed by `ISRG Root X1` (served at `http://yr.i.lencr.org/`). That is what `fullchain.pem` holds; your certificate and the intermediate alone still fail. Every ingress that serves a host needs the full chain: the UI host is served by two ingresses (`/` and `/api/ws`), each with its own Secret, and the controller may answer with either.

## 2. Install the databases

The databases chart creates two PostgreSQL 16 clusters with pgvector and the Secrets that hold their passwords. Use the cluster's default StorageClass, or set `defaults.storageClass`. A `databases-values.yaml` is optional; the defaults are 20 GiB and 2 GiB of memory per cluster.

These commands install the latest release. To install a known one, add `--version X.Y.Z` to every command that names `lore-databases` or `lore-install`, the same version for both; the releases page of the Lore repository lists them, and a release `vX.Y.Z` is chart version `X.Y.Z`.

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases \
  -n lore-db --create-namespace
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

The wait prints `condition met` for both. To keep Lore's own pods off the agents' nodes, add `--set global.nodeSelector.pool=management` here and in step 4 (see "Run on a management node pool").

**Alternative: Azure Database for PostgreSQL.** Skip this step. Create a PostgreSQL 16 server, allow-list the extension `vector` in the server parameter `azure.extensions`, and create a database `lore` owned by a role `lore`, and a database `floor` with its own role. In the values file of step 3 set `secrets.loreDbPassword`, `secrets.floorDbConnectionString` (`postgres://floor:<password>@<server>.postgres.database.azure.com:5432/floor`) and `LORE_DB_HOST` in the `env:` of lore-api, lore-ui and lore-stations. If the role `lore` may not create the extension, a server admin runs `CREATE EXTENSION IF NOT EXISTS vector;` in database `lore` once.

## 3. Fill in the values file

```bash
helm pull oci://ghcr.io/re-cinq/charts/lore-install --untar
cp lore-install/values.aks.example.yaml my-values.yaml
grep -n CHANGE-ME my-values.yaml
```

Replace each placeholder and every `example.com` (the chart stops on a leftover `CHANGE-ME`, but it cannot tell that `lore.example.com` is not your host). The file holds secrets, so keep it out of git.

| Value | What it is |
| ----- | ---------- |
| `secrets.githubApp.*`, `global.github.org`, `GITHUB_APP_SLUG` | from [GitHub setup](../github-setup.md), with `https://<ui host>` and `https://<api host>` |
| `secrets.openaiApiKey`, `OPENAI_BASE_URL` | the Foundry key and `https://<resource>.openai.azure.com/openai/v1`, for Lore's own model calls and embeddings |
| `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, the Secrets `lore-anthropic-key` and `lore-stations-anthropic-key` | only when Lore's own calls run on a Claude deployment in Foundry instead of an OpenAI one: see the paragraph below the table |
| `LORE_FACT_MODEL`, `LORE_EVAL_LLM_MODEL`, `LORE_EMBEDDING_MODEL` | the names of your Foundry deployments, since Foundry finds a model by its deployment name. `LORE_FACT_MODEL` is the chat model for Lore's own calls, `LORE_EVAL_LLM_MODEL` the chat model that scores the context Lore builds (the same deployment is fine), and `LORE_EMBEDDING_MODEL` the embedding model for search. `LORE_FACT_MODEL` is required under both `lore-api.env` and `lore-stations.env`, since each service makes its own calls: without it the chart stops the install, and every Lore model call would fail |
| `host:` of every entry under `ingresses`, `LORE_API_URL`, `LORE_UI_URL`, `LORE_WEBHOOK_URL`, `LORE_API_PUBLIC_URL`, `LORE_WS_URL` | your hostnames. `LORE_WS_URL` is `wss://<ui host>/api/ws`, on the UI's host |
| `lore-stations.env.LORE_API_URL` | `http://lore-api.lore-api.svc.cluster.local:3000`, `lore-api`'s in-cluster address, never the public host. The stations call `lore-api` with it (plans, run episodes, spec review results, onboarding keys). The chart sets it by default, but your `lore-stations.env` replaces the defaults, so keep this line when you override it |
| `lore-stations.ingestUrl` | the public `https://<api host>`. Onboarding writes it to each repository as `LORE_INGEST_URL`, which the repository's CI posts its ingest to; left empty, onboarding says the variable is not set and no repository can reach Lore |
| `floor.agentNetworkPolicy.nodeLocalDnsAddress` | optional. The default `169.254.20.10` lets agent pods reach a NodeLocal DNSCache. If your cluster runs none, set it to `""` so they reach only the cluster's DNS pods. If it runs one on another address, put that address here |
| Utopia lines | see the last section, or set `utopia.enabled` and `lore-platform.lore-api.utopia.enabled` to `false` and delete the `global.oidc`, `utopia` and `secrets.oidc` blocks |

For an Anthropic key instead of Foundry for Lore's own calls, set `secrets.anthropicApiKey`, delete `secrets.openaiApiKey`, and delete `OPENAI_BASE_URL` and every line ending in `_PROVIDER` or `_MODEL` under `lore-api` and `lore-stations`. Search is then keyword-only, and `/healthz` can report `degraded` with HTTP 200.

For Lore's own calls on a Claude model deployed in Foundry, set `LORE_LLM_PROVIDER: anthropic`, `ANTHROPIC_BASE_URL: https://<resource>.services.ai.azure.com/anthropic` (the same address as the agents' `<claude url>` in step 5, including any gateway in front of it) and `ANTHROPIC_MODEL` to the deployment's name under both `lore-api.env` and `lore-stations.env`, and put the Foundry key in the Secrets `lore-api/lore-anthropic-key` and `lore-stations/lore-stations-anthropic-key`, key `anthropic-api-key` (or in `secrets.anthropicApiKey`). With `ANTHROPIC_BASE_URL` set, Lore sends the key in the `x-api-key` header and sends no `Authorization` header; releases 2.0.0 to 2.3.0 sent it as `Authorization: Bearer` instead ([Upgrades](upgrades.md#the-anthropic-key-on-a-custom-base-url)). The Claude 5 models (`claude-sonnet-5-5`, `claude-opus-5-5`) work from the release that offers them the tool instead of forcing it; on an earlier release they fail every structured call with `tool_choice: type "tool" and "any" are not supported for this model`.

**GitHub Enterprise.** For a Server or a data-residency tenant (`<name>.ghe.com`), create the GitHub App there and uncomment `GITHUB_HOST` in the three `env:` blocks, with the bare host name. A Server on a private address needs a rule under `floor.agentNetworkPolicy.extraEgress`, which `values.yaml` shows. github.com needs nothing. Your onboarded repositories' Actions runners must reach the API host.

Check the file offline:

```bash
helm template lore oci://ghcr.io/re-cinq/charts/lore-install -n lore-floor -f my-values.yaml > /dev/null && echo ok
```

## 4. Install Lore

`lore-databases` already created `lore-floor`. With your own databases, create the namespace separately first if it is missing. [Namespace setup and upgrade safety](../../deploy/install/README.md#namespace-safety-on-upgrade).

```bash
kubectl config current-context
helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install \
  -n lore-floor -f my-values.yaml --wait --timeout 15m
```

The release must be named `lore` and live in `lore-floor`. It ends with `STATUS: deployed`. Tokens you left empty are generated and kept.

## 5. Give the agents their model key

The floor owns `agent-secrets` and creates it empty. Agent pods read their model credentials from it. The commands never print the key. Agents reach Lore with a token the floor makes for each run, so you copy no token by hand. An install that came from 1.3.0 may still hold an entry `lore-mcp-auth` here: this release does not read it, and it may stay. For agents on Foundry, `<codex url>` is `https://<resource>.openai.azure.com/openai/v1` and `<claude url>` ends in `.services.ai.azure.com/anthropic`.

```bash
read -rs FOUNDRY_KEY
kubectl -n lore-floor patch secret agent-secrets --type merge -p "{\"stringData\":{
  \"AGENT_PROVIDER\":\"foundry\",
  \"AZURE_OPENAI_BASE_URL\":\"<codex url>\", \"AZURE_OPENAI_API_KEY\":\"${FOUNDRY_KEY}\",
  \"ANTHROPIC_FOUNDRY_BASE_URL\":\"<claude url>\", \"ANTHROPIC_FOUNDRY_API_KEY\":\"${FOUNDRY_KEY}\"}}"
unset FOUNDRY_KEY
```

It prints `secret/agent-secrets patched`. A cluster runs one provider. Entra ID sign-in to Foundry is not supported, only keys. Lore's own calls on an OpenAI deployment send the key as `Authorization: Bearer`, and on a Claude deployment, where `ANTHROPIC_BASE_URL` is set, as `x-api-key` with no `Authorization` header. An endpoint that takes the key only in another header, such as an API Management gateway that wants `x-api-key` or `Ocp-Apim-Subscription-Key` on its OpenAI route, needs `secrets.openaiApiKey` set to the key the gateway expects, and `OPENAI_BASE_URL` set to the gateway's OpenAI route and `OPENAI_API_KEY_HEADER` to that header name under both `lore-api.env` and `lore-stations.env`: chat, embeddings and the model check then send the raw key in it and no `Authorization`, and follow no redirect. With `LORE_LLM_PROVIDER: anthropic` for Lore's own calls and `LORE_EMBEDDING_PROVIDER: openai`, the embeddings take this route, and so does every use still set to `openai` on its own (the example file sets `LORE_EVAL_LLM_PROVIDER` and `LORE_CONTEXT_LLM_PROVIDER` so, and the Settings page can name a provider for the context builder); they all still need `secrets.openaiApiKey`, `OPENAI_BASE_URL` and `OPENAI_API_KEY_HEADER`. Agent pods reach only public addresses on port 443, so a Foundry resource behind a private endpoint needs a rule under `floor.agentNetworkPolicy.extraEgress`, like the one `values.yaml` shows for a GitHub Enterprise Server. For an Anthropic key, set `ANTHROPIC_API_KEY` instead and omit `AGENT_PROVIDER`.

This Secret holds the model key only. A credential one repository's agents need, such as a package registry's token, is set in Lore on that repository's Settings page, with no `kubectl`. See [Pass secrets to agents](https://re-cinq.github.io/lore/run/agent-secrets/).

On Foundry a model is found by its deployment name, so each agent needs a deployment named exactly after its model id. The shipped agents name these models (`node scripts/list-agent-models.mjs` prints this table from the agent files, so run it on the release you install):

| Model id | Agents |
| -------- | ------ |
| `claude-sonnet-5-5` | 14 |
| `gemini-4-hydrogen` | 13 |
| `gemini-4-argon` | 7 |
| `gemini-4-carbon` | 4 |
| `claude-opus-5-5` | 1 |

Create one Foundry deployment for each Claude id, named exactly so, before the first run, or change those agents' model on the `/agents` page to a deployment you have. Agents that name Gemini models do not go through Foundry at all: move them to a deployed model on `/agents`. An agent whose model has no deployment fails its first run with a 404 from Foundry.

Check which models the cluster can run. The subsystem keeps a model catalog, refreshed every hour, and the floor reports it:

```bash
kubectl -n lore-floor get mc default -o yaml
```

Under `status.vendors`, the entries with `provider: foundry` list each model that has a deployment. The catalog sends one tiny request per agent model to find out, so the first list can take up to an hour after the key is set; a model answered with an error is named in that entry's `error`. An agent whose model is missing has a red dot on `/agents` that names the model, and its runs fail at once, before any pod starts, with `agent <name> names model <model>, which no cluster can run`. The agent form marks such a model "not listed on any cluster". A catalog that could not tell, for example right after the install or with a key it could not read, blocks nothing.

## Models behind an API gateway

An API gateway in front of Foundry, such as Azure API Management, often refuses `Authorization: Bearer` and takes the key only in a header of its own, usually `x-api-key` or `Ocp-Apim-Subscription-Key`. It then answers `401` with `Access denied due to missing subscription key`. This is what each part that calls a model sends, and what makes it pass:

| Part | Sends the key as | Behind such a gateway | Gateway on a private address |
| ---- | ---------------- | --------------------- | ---------------------------- |
| Lore's own calls on an OpenAI deployment (chat, embeddings, model check) | `Authorization: Bearer` | `OPENAI_API_KEY_HEADER` names the header, see step 5 | reachable: lore-api and the stations have no egress limit |
| Lore's own calls on a Claude deployment (`ANTHROPIC_BASE_URL` set) | `x-api-key`, no `Authorization` | passes a gateway that wants `x-api-key`; Lore has no setting for another header, though the Anthropic client also sends the headers in `ANTHROPIC_CUSTOM_HEADERS` | reachable |
| Utopia, chat and embeddings | `Authorization: Bearer` | `UTOPIA_CHAT_API_KEY_HEADER` and `UTOPIA_EMBED_API_KEY_HEADER` under `utopia.env`, see the Utopia section | in the cluster: `utopia.network.allowTo`; outside it: blocked unless a cluster admin allows it, see the Utopia section |
| Claude Code in agent pods (`ANTHROPIC_FOUNDRY_*`) | `x-api-key` | passes a gateway that wants `x-api-key`, with `ANTHROPIC_FOUNDRY_BASE_URL` set to the gateway's Claude route; another header has no setting | a rule under `floor.agentNetworkPolicy.extraEgress`, see step 5 |
| Codex in agent pods (`AZURE_OPENAI_*`) | `Authorization: Bearer` (the provider profile the run pod writes) | no Lore setting: with that profile, a gateway that refuses Bearer refuses Codex | a rule under `floor.agentNetworkPolicy.extraEgress` |
| The agent model catalog's check of each Foundry deployment (the agent controller) | `api-key` | no setting: a gateway that refuses `api-key` answers `401`, and the catalog cannot confirm the deployment; it shows that error instead | – |

The agent rows come from the agent subsystem's code. For Codex, the run pod's init container writes a Foundry provider block into `~/.codex/config.toml` with `env_key = "AZURE_OPENAI_API_KEY"`, which Codex sends as Bearer, and no header lines. For Claude Code, the run pod sets `CLAUDE_CODE_USE_FOUNDRY=1`. Claude Code's Foundry mode reports the errors of Anthropic's public Foundry client, and that client sends a key in `x-api-key`; the CLI's own code is not public, so check this row once against your gateway, for example with one agent run. A run pod receives only named entries of `agent-secrets`: `AGENT_PROVIDER`, its CLI's provider entries and key, and the credentials its run names, such as MCP server headers and git tokens. Another entry, such as `ANTHROPIC_CUSTOM_HEADERS`, does not reach the CLI. The agent controller checks each deployment with a request of its own to the same `AZURE_OPENAI_BASE_URL` and `ANTHROPIC_FOUNDRY_BASE_URL`, with the key in `api-key`. Until the agent subsystem gains a header setting, give the agents a route that takes `x-api-key` for Claude Code and Bearer for Codex, and `api-key` too if the catalog should confirm the deployments, or the Foundry resource itself. A rule under `floor.agentNetworkPolicy.extraEgress` replaces that list as a whole, so keep the `lore-mcp-gateway` rule from `values.yaml` in it beside your own.

## Verify the install

```bash
kubectl get pods -A
curl -s https://<api host>/healthz
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://<ui host>/
curl -s -i -X POST https://<api host>/api/webhook/github -H 'x-hub-signature-256: sha256=deadbeef' -H 'x-github-event: ping' -d '{}'
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<mcp host>/mcp
```

| Check | Good result |
| ----- | ----------- |
| pods | all `Running` or `Completed`: `lore-floor-api`, `lore-floor-cluster-agent`, `agent-controller` (`lore-floor`), `lore-api`, `lore-mcp-gateway`, `lore-ui`, `lore-stations`, `lore-dgraph-alpha-0`, and the two databases |
| `/healthz` | `{"status":"ok"}`, with no `llm.problems`. A `degraded` answer that lists one names the model setting to fix (see "If it fails") |
| UI | `307` to `/auth/signin` |
| webhook, bad signature | `401`. This proves only that the route is up, not that GitHub can reach it |
| MCP gateway, no token | `401` (skip it if you left the MCP host out) |

The check that GitHub reaches Lore comes after you onboard a repository. Once its onboarding pull request merges, and again each time you run Update setup on it, Lore checks the setup itself and lists the result under the repository page's header: "Webhook" (the hook is in place), "GitHub reaches Lore" (GitHub delivered a ping to Lore, read from the hook's own deliveries) and "First ingest stored" (the first ingest stored at least one record; it waits up to two hours). A failed check says why: `GitHub cannot reach <host>: …` carries what GitHub recorded, such as a certificate GitHub cannot verify. The repository's Settings, Webhooks, Recent Deliveries shows the same deliveries, and "Last webhook from GitHub" shows a recent time. `/healthz` answers `degraded`, with a `webhook` entry, when a repository is onboarded and no webhook has arrived for 24 hours.

Then sign in at `https://<ui host>` and onboard a repository at `/onboard`. Lore creates the repository's webhook itself, at `https://<api host>/api/webhook/github`, so GitHub must reach that host. Lore refuses a `LORE_WEBHOOK_URL` or `ingestUrl` that names `localhost`, a loopback address or an in-cluster service: it creates no webhook and writes no `LORE_INGEST_URL` variable, and says so in the onboarding pull request and in the web UI's webhook check. Once its onboarding pull request has merged, switch a loop on in the repository's Loops tab: its dot turns green. A yellow dot with "On, but nothing starts: the repository's onboarding pull request has not merged" means Lore has not seen that pull request merge yet.

## Run on a management node pool

Label and taint a pool, then add to `my-values.yaml` (and to the databases chart as `global:` the same way):

```yaml
global:
  nodeSelector: { pool: management }
  tolerations: [{ key: pool, operator: Equal, value: management, effect: NoSchedule }]
```

This places every pod of Lore, the floor, the agent subsystem and Utopia. Databases and Dgraph follow it only if their disks can move, which cloud disks do within a zone. Agent run pods are not covered. A taint on the pool keeps them off it.

## Azure Workload Identity and backups

Azure Workload Identity lets a pod act as a managed identity without a stored key. It takes an annotation on the Kubernetes service account and a label on the pod, and both are values of the chart. The one place Lore uses it is the daily Azure cost sync, which fills the Spend page:

1. Your cloud admin creates a managed identity with the Cost Management Reader role and federates it to `system:serviceaccount:lore-stations:lore-stations`.
2. In `my-values.yaml`, uncomment the lines at the end of the `lore-stations` block: `serviceAccount.annotations` with the identity's client ID, `podLabels`, and `LORE_AZURE_COST_SCOPE` with your subscription.
3. Run the upgrade.

Backups of the in-cluster databases go to Blob storage through the CloudNativePG barman-cloud plugin, which you install beside the operator:

```bash
kubectl apply -f https://github.com/cloudnative-pg/plugin-barman-cloud/releases/download/v0.11.0/manifest.yaml
```

Then write a `databases-values.yaml` with the block below, add `-f databases-values.yaml` to the command of step 2 and run it again:

```yaml
defaults:
  serviceAccountAnnotations: { azure.workload.identity/client-id: <client id> }
lore:
  backup:
    schedule: "0 0 2 * * *"
    retention: 30d
    configuration:
      destinationPath: https://<account>.blob.core.windows.net/<container>/lore-db
      azureCredentials: { inheritFromAzureAD: true }
```

Repeat the block under `floor:` with another path. The databases chart sets the annotation on the database service account but has no value yet for the pod label `azure.workload.identity/use: "true"`, which Azure Workload Identity also needs. Expect `inheritFromAzureAD` not to work until it has one, and use a storage account key in `azureCredentials` instead (`storageAccount` and `storageKey`, each the name and key of a Secret in `lore-db`). Dgraph runs as one pod with one volume and has no backup of its own. It is being removed from Lore.

## Optional: Utopia with Microsoft Entra sign-in

Utopia mirrors each repository's specs and ADRs into a knowledge graph. How large its database should be is in [Size Utopia's database](README.md#size-utopias-database).

1. Your cloud admin registers an app in your tenant, single tenant, with the redirect URI `https://<utopia host>/api/v1/auth/oidc/callback`, and creates a client secret.
2. On that app, the admin adds the optional ID-token claims `email` and `xms_edov` (under Token configuration, or in the app manifest). `xms_edov` is Microsoft's statement that the owner of the email's domain is verified. Utopia opens an account only when it is true, because Entra does not verify the `email` claim by itself.
3. In the values file, set the issuer `https://login.microsoftonline.com/<tenant GUID>/v2.0` (the GUID, not the domain) and `allowedDomains` in `global.oidc`, and the same two values in `utopia.oidc`. The client ID and secret go in `secrets.oidc`.
4. After the install, sign in at `https://<utopia host>` and create Lore's workspace, as described next, before you configure any models.

Give Lore a Utopia workspace of its own. Everyone who signs in to Utopia becomes a member of its oldest workspace, so create a new one and add as members only the person you keep for Lore and the people who may read every repository Lore mirrors. Lore creates each repository's knowledge base `restricted`: only the people on that base's member list, and Utopia's system admins, can read it, and the Lore person is on it as the admin of every base it creates. The first base of a workspace becomes its default base, which Utopia keeps open to every member of the workspace for good, so Lore creates an empty base named `Workspace default (kept empty by Lore)` first in an empty workspace. Leave that base empty.

Then switch to Lore's workspace and, under Administration, tab Models, enter the chat and embedding deployments of your Foundry resource. Utopia keeps the model settings per workspace, and a new workspace does not take them over from another one, so enter them in Lore's workspace (and in any other workspace whose bases should be extracted). Without them Utopia stores Lore's documents and extracts nothing.

Utopia sends the model key as `Authorization: Bearer`. From Utopia `0.1.0-re.73` (the `utopia.image.tag` in the chart's `values.yaml`; an earlier one ignores the variables below, so upgrade to a Lore release that pins it), behind a gateway that takes the key only in a header of its own, such as `x-api-key` or `Ocp-Apim-Subscription-Key`, enter the gateway's routes as the Base URLs in the Models tab, with the key the gateway expects (for API Management, the subscription key of that route, not the Foundry key) as API key, and name the header under `utopia.env` in `my-values.yaml`: `UTOPIA_CHAT_API_KEY_HEADER` for the chat endpoint, `UTOPIA_EMBED_API_KEY_HEADER` for the embedding endpoint. Utopia then sends the raw key from the Models tab in that header and no `Authorization` header, and it follows a redirect only while it stays on the endpoint's own origin. `UTOPIA_LLM_API_KEY_HEADER` names one header for both and is read where the specific variable is unset or blank. An endpoint whose variable is unset, and with no `UTOPIA_LLM_API_KEY_HEADER`, keeps Bearer: to put only the chat model behind the gateway and keep the embedding model on Bearer elsewhere, set only `UTOPIA_CHAT_API_KEY_HEADER` and remove `UTOPIA_LLM_API_KEY_HEADER`. The header applies to the whole Utopia process, in every workspace. Utopia reads the variables when it starts, so run the upgrade below after you change them. They cover the chat and embedding calls only; the OCR and transcription endpoints in Utopia's settings keep Bearer.

```yaml
utopia:
  env:
    UTOPIA_CHAT_API_KEY_HEADER: x-api-key
    UTOPIA_EMBED_API_KEY_HEADER: x-api-key
```

Utopia's pod reaches public addresses on ports 443 and 80, and in-cluster services that `utopia.network.allowTo` names by namespace, pod labels and port. Its chart has no setting for a private address outside the cluster, so a gateway or Foundry resource behind a private endpoint is blocked by default. Egress rules add up, so a cluster admin can allow just that address on port 443 with a NetworkPolicy of their own for the pods labelled `app: utopia`.

Lore's write token for Utopia is made once by hand. Sign in to Utopia as the person you keep for Lore. That person must be an admin of Lore's workspace and should not be a Utopia system admin: the first person ever to sign in becomes one, so do not use that account. Under Account, Agents & tokens, issue a personal access token with scope `write`, no knowledge-base limit (a limited token cannot create a base) and an expiry you will rotate within, never `0`. Store it and tell lore-api where it is:

```bash
read -rs UTOPIA_TOKEN
kubectl -n lore-api create secret generic utopia-token --from-literal=token="${UTOPIA_TOKEN}"
unset UTOPIA_TOKEN
```

Then set `lore-platform.lore-api.utopia.tokenSecret: utopia-token` and `lore-platform.lore-api.utopia.workspaceId` (the id in the workspace's Utopia URL, `/workspaces/<id>`) in `my-values.yaml` and run the upgrade below. Without the token Lore still starts, and a person sets each repository's knowledge base up by hand.

Lore's token reads, and creates sources in, only the bases whose member list holds the Lore person (a source's own push key keeps working either way). That is true of every base Lore created with this token. If a person sets a repository up by hand, or you issue the token to another person later, add the Lore person to each existing base under the base's Members in Utopia, or Lore finds nothing in it.

When lore-api starts it logs a line starting `[utopia]` for each of its bases that every member of the workspace can read (`is open`, or `is its workspace's default base`) and for each base its token cannot see (`is not listed`). Bases created by a Lore release before 2026-11-23 are open. Restrict them as described under [Restrict existing bases](#restrict-existing-bases).

Setup refuses with 409 instead of guessing: `utopia_base_open` when the base it would use is open (restrict it in Utopia first; a workspace's default base cannot be restricted), and `utopia_base_not_listed` when the base Lore already records for the repository is not visible to the account whose token you sent (run setup as a member of that base, or add the account to its members in Utopia).

### Restrict existing bases

Lore restricts the bases it already holds in place: each keeps its id, its sources and its documents, and nothing is pushed again. A restricted base is read only by the people on its own member list and by Utopia's system admins, so prepare the member lists first:

1. In Utopia, open each base the `[utopia]` lines name and, under Members, add everyone who must keep reading it. Check that the Lore person is on each list too. Lore leaves a base without it open and answers `lore_not_member`, because restricting it would hide the base from Lore's own reads.
2. Sign in to Utopia as a person who is admin of the bases, usually the Lore person, and copy the value of the `utopia_token` cookie from your browser's developer tools. That is the session token: Utopia changes a base's visibility for a session only, not for a personal access token. It stays valid after you close the page, so do not save it anywhere.
3. Run the commands below with `LORE_API_URL` set to Lore's address and `LORE_ADMIN_TOKEN` to a Lore service token with the admin scope that no person minted, such as the deployment's ingest token. A person's session, and any token a person minted under `/api/tokens`, is refused with 403, because the route reads and changes the bases of every repository. Put the Lore person's Utopia email in place of `<lore email>`. `read -rs` asks for the session token without showing it or writing it to the shell history, and `printf` hands it to `curl` on its standard input, so it never appears in a command line. Lore uses it for this call alone and neither stores nor logs it.

```bash
read -rs UTOPIA_SESSION
printf '{"session_token": "%s", "lore_email": "%s"}' "${UTOPIA_SESSION}" "<lore email>" |
  curl -sS -X POST "${LORE_API_URL}/api/utopia/bases/restrict" \
    -H "Authorization: Bearer ${LORE_ADMIN_TOKEN}" -H "Content-Type: application/json" \
    --data-binary @-
unset UTOPIA_SESSION
```

The answer lists each base under `bases` with its outcome:

- `restricted`: done. With `unchanged: true`, the base was already restricted and was left as it was.
- `stays_open`: the base is its workspace's default base, which Utopia keeps open. Moving a repository or the org memory off it is a separate step that this release does not cover yet.
- `lore_not_member`: the Lore person is not on the base's members, and the base is still open. With `reverted: true`, the base was restricted, Lore's own token could no longer read it, and Lore opened it again at once: the email you sent is probably not the Lore person's. Add the Lore person to the base's members, check the email, then run the commands again.
- `refused`: Utopia refused with a 4xx status; `message` holds its status and error code. `403` means the person whose session you sent is not admin of that base. If `message` says the base is not listed for Lore's token, the base is in another workspace or Lore's token cannot read it, and it was not changed. With `reverted: true`, Lore could not check that its token still reads the base and opened it again.
- `lore_lost_access`: the base is restricted, Lore's own token cannot read it, and opening it again failed. lore-api also logs a `[utopia]` line for it. Act at once: in Utopia, add the Lore person to the base's members, or open the base again under its settings. Until then Lore cannot read or set up anything in that base.
- `timeout` or `no_answer`: Utopia's answer to the change did not arrive in time or could not be read, or Utopia answered 408, 429 or a 5xx. Lore then checked that its own token still reads the base. With `pending: true`, Utopia still lists the base open but may apply the change later: wait a minute and run the commands again. The second run either finds the base restricted and leaves it, or restricts it again.

Only one run happens at a time, across all lore-api replicas. If you start the commands while another run is going, the answer is 409 with the code `restrict_running` and nothing is changed; run them again once the other run has answered. Running the commands again is safe: a base that is already restricted is answered `restricted` with `unchanged: true` and is not changed, and Lore opens a base again only right after it restricted that base itself. After `bases`, `visibility` lists each base as Lore's own token sees it: every base should read `restricted`, apart from a workspace's default base. If `visibility_error` is set, Lore's token could not list the bases at the end, for example because it expired. `bases` still says what was done to each base. If the token failed from the start, no base was changed and each is answered `refused`. To check, restart lore-api, which then logs no `[utopia] … is open` line, and sign in to Utopia with an ordinary account: `https://<utopia host>/api/v1/kbs/<kb_id>` must answer 404 for every restricted base.

## Upgrade

Coming from a release before 2.0.0, follow [Upgrade to the GitHub-decides-access release](README.md#upgrade-to-the-github-decides-access-release) first: it gives the order, and what the upgrade does by itself. An installation made with Helm 4 and `--create-namespace` needs [namespace safety on upgrade](../../deploy/install/README.md#namespace-safety-on-upgrade) before its databases are upgraded.

```bash
helm upgrade --install lore oci://ghcr.io/re-cinq/charts/lore-install --version <new version> \
  -n lore-floor -f my-values.yaml --wait --timeout 15m
```

Compare the new chart's `values.aks.example.yaml` with your file first. An upgrade keeps every Secret and both databases. Generated tokens are read back, and a Secret you made yourself is never touched. Upgrade `lore-databases` the same way when its version changes.

## Remove

`helm uninstall lore -n lore-floor` deletes the release, including the `lore-dgraph` namespace and the Dgraph volume. The namespaces `lore-api`, `lore-ui`, `lore-stations` and `lore-floor` stay. `helm uninstall lore-databases -n lore-db` deletes the two clusters, so check `kubectl -n lore-db get pvc`. Its namespaces and the password Secrets it wrote stay. Utopia's volumes live in `lore-floor`.

## If it fails

| Message | Cause and fix |
| ------- | ------------- |
| `the planning stations require LORE_API_URL to write to a plan` (a planning station fails), or the stations' `/healthz` `degraded` naming `LORE_API_URL` | `lore-stations.env` has no `LORE_API_URL`, usually because your values replaced the chart's defaults. Add `LORE_API_URL: http://lore-api.lore-api.svc.cluster.local:3000` under `lore-platform.lore-stations.env`, run the install again. |
| GitHub's Recent deliveries for the repository's webhook show a TLS or certificate verification error | The ingress serves your certificate without its intermediates. Recreate the TLS Secret from the full-chain file (step 1) and check with `openssl s_client` that it answers `0 (ok)`. |
| An agent run fails with a 404 from the model endpoint naming a model | No deployment is named after that agent's model id. Create it, or change the agent's model on `/agents` (step 5). |
| An onboarding run says `LORE_INGEST_URL` is not set | `lore-stations.ingestUrl` is empty. Set it to `https://<api host>` (step 3), run the install again, then "Update setup" on the repository. |
| "No webhook from GitHub yet" on the repository's page, or `/healthz` `degraded` with a `webhook` entry | GitHub's deliveries do not reach Lore. Open the GitHub App's Advanced, Recent deliveries: a TLS or certificate error there means the ingress serves an incomplete certificate chain (see step 1), any other error names what GitHub met on its way to `https://<api host>/api/webhook/github`. |
| `utopia.oidc.issuer and utopia.oidc.allowedDomains must repeat global.oidc until Utopia reads the shared block` | The two blocks differ. Make them equal. |
| `Secret lore-api/github-app-credentials does not exist: set secrets.githubApp, or create it yourself with the keys app-id, private-key, webhook-secret` | You emptied a group and made no Secret. Fill it or create the Secret. |
| `/healthz` reads `degraded` with `llm.problems`, or a lore-api or stations log line `[lore-api] LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name` | Lore's own model calls have no model. Set `LORE_FACT_MODEL` to the deployment name under both `lore-api.env` and `lore-stations.env` and run the install again. The same line names a `LORE_<USE>_LLM_MODEL` a use with its own provider lacks. |
| `LORE_FACT_MODEL=<name> is not a model this endpoint serves` | The endpoint lists its models and that name is not among them. Use the exact deployment name. `... is not verified` means the endpoint does not list models (some gateways), so Lore could not check the name; it is not an error by itself. |
| `lore-api: env.LORE_FACT_MODEL is required when env.LORE_LLM_PROVIDER is openai` (or `lore-stations:`) | That service's `env` sets the openai provider without a model. Add `LORE_FACT_MODEL` under it. |
| The migration Job fails on a managed server (`kubectl -n lore-ui logs job/lore-ui-migrate`) | Its log prints the statement `CREATE EXTENSION IF NOT EXISTS vector;`. Allow-list `vector`, have an admin run it, and run step 4 again. |
| `401` with `Access denied due to missing subscription key` | A gateway in front of Foundry refuses the header the caller sends. See [Models behind an API gateway](#models-behind-an-api-gateway) for which part sends what and the setting that changes it. |
| `tool_choice: type "tool" and "any" are not supported for this model` | Lore's own calls are on a Claude 5 model (`claude-sonnet-5-5`, `claude-opus-5-5`) on a release that forces the tool. Upgrade Lore, or set `ANTHROPIC_MODEL` to an older Claude deployment until you do. |
