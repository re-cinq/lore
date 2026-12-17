# Install Lore on Google GKE

You will have Lore, the floor and the agent subsystem running on a GKE cluster, behind Traefik with certificates from cert-manager. Lore's own model calls use Vertex AI or an Anthropic key. Utopia, the knowledge graph, is optional and uses Google sign-in here: the example values file has it switched on, and step 3 says how to switch it off. Plan on two hours, longer if DNS or IAM is slow.

## Before you start

| You need | Who provides it |
| -------- | --------------- |
| GKE 1.30 or newer (the Traefik chart of step 1 needs it; with another ingress controller, 1.29 for CloudNativePG) with Workload Identity, Helm 3.10 or newer, `kubectl` with cluster-admin once (the operators install CRDs) | your cloud admin |
| A network plugin that enforces NetworkPolicy (GKE Dataplane V2 does). Without enforcement the agent pods' egress rules have no effect | your cloud admin |
| A default StorageClass for ReadWriteOnce volumes | your cloud admin |
| Room for the workloads: 3 nodes of 8 vCPU and 32 GiB for the platform, 2 of the same size for agents (an estimate from requests and limits, not a measurement) | your cloud admin |
| Two to four DNS names for one public IP. Always the UI and the API. Utopia if you keep it on. The MCP gateway only if something outside the cluster has to call it: agent pods use its in-cluster address, so to leave it out delete the `lore-mcp` line under `ingresses` | your cloud admin |
| A GitHub App ([GitHub setup](../github-setup.md)) | your GitHub organization owner |
| For Lore's own model calls: a Google service account with `roles/aiplatform.user` (Vertex), or an Anthropic API key | your cloud admin, or you |
| For the agents: an Anthropic or a Gemini API key (step 5), also when Lore's own calls use Vertex | you |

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

It shows `READY True`. Without cert-manager, remove `clusterIssuer` from the values file in step 3 and create a TLS Secret named `<ingress name>-tls` in each namespace yourself.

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

The databases chart creates two PostgreSQL 16 clusters with pgvector and the Secrets that hold their passwords. It uses the cluster's default StorageClass unless you set `defaults.storageClass`.

These commands install the latest release. To install a known one, add `--version X.Y.Z` to every command that names `lore-databases` or `lore-install`, the same version for both; the releases page of the Lore repository lists them, and a release `vX.Y.Z` is chart version `X.Y.Z`.

```bash
helm upgrade --install lore-databases oci://ghcr.io/re-cinq/charts/lore-databases \
  -n lore-db --create-namespace
kubectl -n lore-db wait --for=condition=Ready cluster/lore-db cluster/floor-db --timeout=300s
```

The wait prints `condition met` for both.

**Alternative: Cloud SQL.** Skip this step. Create a PostgreSQL 16 instance with pgvector, a database `lore` owned by a role `lore`, and a database `floor` with its own role. In the values file of step 3 set `secrets.loreDbPassword`, `secrets.floorDbConnectionString` (`postgres://floor:<password>@<host>:5432/floor`) and `LORE_DB_HOST` in the `env:` of lore-api, lore-ui and lore-stations. If the role `lore` may not create the extension, an admin runs `CREATE EXTENSION IF NOT EXISTS vector;` in database `lore` once.

## 3. Fill in the values file

```bash
helm pull oci://ghcr.io/re-cinq/charts/lore-install --untar
cp lore-install/values.gke.example.yaml my-values.yaml
grep -n CHANGE-ME my-values.yaml
```

Replace each placeholder and every `example.com`. The file holds secrets, so keep it out of git.

| Value | What it is |
| ----- | ---------- |
| `secrets.githubApp.*`, `global.github.org`, `GITHUB_APP_SLUG` | from [GitHub setup](../github-setup.md), with `https://<ui host>` and `https://<api host>` |
| `host:` of every entry under `ingresses`, `LORE_API_URL`, `LORE_UI_URL`, `LORE_WEBHOOK_URL`, `LORE_API_PUBLIC_URL`, `LORE_WS_URL` | your hostnames. `LORE_WS_URL` is `wss://<ui host>/api/ws`, on the UI's host |
| `lore-stations.env.LORE_API_URL` | `http://lore-api.lore-api.svc.cluster.local:3000`, `lore-api`'s in-cluster address, never the public host. The stations call `lore-api` with it (plans, run episodes, spec review results, onboarding keys). The chart sets it by default, but your `lore-stations.env` replaces the defaults, so keep this line when you override it |
| `lore-stations.ingestUrl` | the public `https://<api host>`. Onboarding writes it to each repository as `LORE_INGEST_URL`, which the repository's CI posts its ingest to; left empty, onboarding says the variable is not set and no repository can reach Lore |
| `GCP_PROJECT`, and `serviceAccount.annotations` under `lore-api` | your project, and `iam.gke.io/gcp-service-account: lore-api@<project>.iam.gserviceaccount.com`, the Google service account that holds `roles/aiplatform.user` |
| Utopia lines | see the last section, or set `utopia.enabled` and `lore-platform.lore-api.utopia.enabled` to `false` and delete the `global.oidc`, `utopia` and `secrets.oidc` blocks |

The example sends Lore's own calls to Vertex AI (Gemini, and `text-embedding-005` for search) through Workload Identity:

- Your admin lets the Kubernetes service account `lore-api` in namespace `lore-api` act as the Google service account.
- The stations call Vertex too. Add the same annotation under `lore-platform.lore-stations.serviceAccount.annotations`, and have your admin bind the Kubernetes service account `lore-stations` in `lore-stations` the same way.
- `LORE_FACT_MODEL` is set under both `lore-api.env` and `lore-stations.env`, since each service makes its own calls. If you move Lore's own calls to an OpenAI-compatible endpoint (`LORE_LLM_PROVIDER: openai`), it must name that endpoint's model or deployment, under both services, or the chart stops the install.
- The example sets `LORE_TRACE_EXPORTER: cloud-trace`. Traces arrive only if the Google service account also holds `roles/cloudtrace.agent`.

For an Anthropic key instead of Vertex, set `secrets.anthropicApiKey`, delete the `serviceAccount` block, `GCP_PROJECT` and the `vertex` entries, and also delete `LORE_TRACE_EXPORTER: cloud-trace` unless you want it. Search is then keyword-only until you set `LORE_EMBEDDING_PROVIDER: openai`, `secrets.openaiApiKey`, `OPENAI_BASE_URL` and `LORE_EMBEDDING_MODEL` (Lore asks for 768 dimensions, so the model must accept the `dimensions` parameter), and `/healthz` can report `degraded` with HTTP 200 meanwhile. Lore's own calls then run on `ANTHROPIC_MODEL` (Claude's default when unset); the Claude 5 models (`claude-sonnet-5-5`, `claude-opus-5-5`) work from the release that offers them the tool instead of forcing it, and on an earlier one fail every structured call with `tool_choice: type "tool" and "any" are not supported for this model`.

**GitHub Enterprise.** For a Server or a data-residency tenant (`<name>.ghe.com`), create the GitHub App there and uncomment `GITHUB_HOST` in the three `env:` blocks, with the bare host name. A Server on a private address needs a rule under `floor.agentNetworkPolicy.extraEgress`, which `values.yaml` shows. github.com needs nothing.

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

The floor owns `agent-secrets` and creates it empty. Agent pods read their model credentials from it. The commands never print the key. Agents reach Lore with a token the floor makes for each run, so you copy no token by hand. An install that came from 1.3.0 may still hold an entry `lore-mcp-auth` here: this release does not read it, and it may stay.

```bash
read -rs ANTHROPIC_API_KEY
kubectl -n lore-floor patch secret agent-secrets --type merge \
  -p "{\"stringData\":{\"ANTHROPIC_API_KEY\":\"${ANTHROPIC_API_KEY}\"}}"
unset ANTHROPIC_API_KEY
```

It prints `secret/agent-secrets patched`. A Gemini key goes under `GEMINI_API_KEY`. A Claude Code OAuth token goes under `CLAUDE_CODE_OAUTH_TOKEN`, with `floor.clusterAgent.modelSecretKeys: claude=CLAUDE_CODE_OAUTH_TOKEN` in your values file. A change reaches new runs only. Every agent's model must be one your key serves: `node scripts/list-agent-models.mjs` lists the model ids the shipped agents name and how many agents name each, and `/agents` changes an agent's model.

This Secret holds the model key only. A credential one repository's agents need, such as a package registry's token, is set in Lore on that repository's Settings page, with no `kubectl`. See [Pass secrets to agents](https://re-cinq.github.io/lore/run/agent-secrets/).

Check which models the cluster can run. The subsystem keeps a model catalog, refreshed every hour, and the floor reports it:

```bash
kubectl -n lore-floor get mc default -o yaml
```

Under `status.vendors`, each vendor your key serves lists its models. An agent whose model is missing has a red dot on `/agents` that names the model, and its runs fail at once, before any pod starts, with `agent <name> names model <model>, which no cluster can run`. The agent form marks such a model "not listed on any cluster". A catalog that could not tell, for example right after the install or with a key it could not read, blocks nothing.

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

Label and taint a pool, then add to `my-values.yaml` (and to a `databases-values.yaml` as `global:` the same way, then run step 2 with `-f databases-values.yaml`):

```yaml
global:
  nodeSelector: { pool: management }
  tolerations: [{ key: pool, operator: Equal, value: management, effect: NoSchedule }]
```

This places every pod of Lore, the floor, the agent subsystem and Utopia. Databases and Dgraph follow it only if their disks can move, which cloud disks do within a zone. Agent run pods are not covered. A taint on the pool keeps them off it.

## Backups to Cloud Storage

Backups of the in-cluster databases go to a bucket through the CloudNativePG barman-cloud plugin, which you install beside the operator:

```bash
kubectl apply -f https://github.com/cloudnative-pg/plugin-barman-cloud/releases/download/v0.11.0/manifest.yaml
```

Your admin gives the databases' Kubernetes service accounts (`lore-db` and `floor-db` in `lore-db`) write access to the bucket through Workload Identity. In `databases-values.yaml`, then run step 2 again with `-f databases-values.yaml`:

```yaml
defaults:
  serviceAccountAnnotations: { iam.gke.io/gcp-service-account: <service account>@<project>.iam.gserviceaccount.com }
lore:
  backup:
    schedule: "0 0 2 * * *"
    retention: 30d
    configuration:
      destinationPath: gs://<bucket>/lore-db
      googleCredentials: { gkeEnvironment: true }
```

Repeat the block under `floor:` with another path. Dgraph runs as one pod with one volume and has no backup of its own. It is being removed from Lore.

## Optional: Utopia with Google sign-in

Utopia mirrors each repository's specs and ADRs into a knowledge graph. Create an OAuth client for a web application in your Google Cloud project with the redirect URI `https://<utopia host>/api/v1/auth/oidc/callback`. The example's `global.oidc.issuer` is `https://accounts.google.com`. Set `allowedDomains` (the email domains that may sign in) in `global.oidc` and again in `utopia.oidc`, since the chart refuses a mismatch. The client ID and secret go in `secrets.oidc`. After the install, sign in at `https://<utopia host>` and create Lore's workspace, as described next, before you configure any models. Utopia's database has its own backup setting, `utopia.database.backup.objectStore`. How large its database should be is in [Size Utopia's database](README.md#size-utopias-database).

Give Lore a Utopia workspace of its own. Everyone who signs in to Utopia becomes a member of its oldest workspace, so create a new one and add as members only the person you keep for Lore and the people who may read every repository Lore mirrors. Lore creates each repository's knowledge base `restricted`: only the people on that base's member list, and Utopia's system admins, can read it, and the Lore person is on it as the admin of every base it creates. The first base of a workspace becomes its default base, which Utopia keeps open to every member of the workspace for good, so Lore creates an empty base named `Workspace default (kept empty by Lore)` first in an empty workspace. Leave that base empty.

Then switch to Lore's workspace and, under Administration, tab Models, enter the chat and embedding endpoints (Base URL, Model, API key). Utopia keeps the model settings per workspace, and a new workspace does not take them over from another one, so enter them in Lore's workspace (and in any other workspace whose bases should be extracted). Without them Utopia stores Lore's documents and extracts nothing.

Utopia sends the model key as `Authorization: Bearer`. For an endpoint behind a gateway that takes the key only in a header of its own, name that header under `utopia.env`: `UTOPIA_CHAT_API_KEY_HEADER` for the chat endpoint, `UTOPIA_EMBED_API_KEY_HEADER` for the embedding endpoint. They need Utopia `0.1.0-re.73` or later. [Install on AKS](aks.md#optional-utopia-with-microsoft-entra-sign-in) describes them.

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

Compare the new chart's `values.gke.example.yaml` with your file first. An upgrade keeps every Secret and both databases. Generated tokens are read back, and a Secret you made yourself is never touched. Upgrade `lore-databases` the same way when its version changes.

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
| `secrets.ingestToken is 12 characters; it must be at least 32 (openssl rand -hex 32)` (any token you set yourself) | Use a longer token, or leave it empty and the chart generates one. |
| `tool_choice: type "tool" and "any" are not supported for this model` | Lore's own calls are on a Claude 5 model on a release that forces the tool. Upgrade Lore, or set `ANTHROPIC_MODEL` to an older Claude model until you do. |
