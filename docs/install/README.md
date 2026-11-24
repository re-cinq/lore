# Install Lore

Lore is installed with two Helm charts on one Kubernetes cluster, and every image it pulls is public.

- Lore: the API, the web UI, the stations that do the deterministic steps, and the MCP gateway that agent pods call.
- The floor and the agent subsystem: the engine that runs each agent in its own pod.
- Dgraph, a graph store for memory and traces.
- Two PostgreSQL databases, run by CloudNativePG from the `lore-databases` chart, or your own.
- Utopia, a knowledge graph of your specs and ADRs. It is optional and off by default.

GitHub is the one mandatory external service: a GitHub App and an OAuth App on your organization ([GitHub setup](../github-setup.md)). Besides GitHub you bring a model endpoint (Anthropic, Vertex AI or Microsoft Foundry). Any ingress controller works.

## Words these pages use

| Word | Meaning |
| ---- | ------- |
| assembly line | the steps a piece of work goes through, for example from a ticket to a merged pull request |
| station | one step of an assembly line. An agent does some steps; the stations service does the fixed, scripted ones |
| the floor | the service that runs assembly lines and starts each agent in its own pod. It runs in the namespace `lore-floor` |
| agent subsystem | the controller the floor uses to create agent pods. It is installed with the floor |
| MCP gateway | the address agent pods call to read and write Lore's context. MCP is the protocol coding agents use to call tools |
| courier jobs | Kubernetes CronJobs named `lore-stations-courier-*`. Each one sends a single HTTP request to the stations service at its scheduled time, and the stations service does the work. Every hour one deletes expired memories. Once a day the others remove low-value memories, summarize the week's facts into patterns, and fetch model and cloud costs for the Spend page |
| pack | a git repository of yours with your own agents and assembly lines ([pack layout reference](../using-lore/pack-layout-reference.md)). Optional |

Pick your case:

- [Azure AKS](aks.md), with Microsoft Foundry and Traefik.
- [Google GKE](gke.md), with Vertex AI or Anthropic and Traefik.
- [One machine with kind](local.md), for a trial. It is also the smallest install: GitHub, one model key and nothing else, which is what you get from either cloud page when you skip its Utopia section.

The values you can set are in [`deploy/install`](../../deploy/install/README.md), including the table of Secrets you can create yourself.

## Upgrade to the GitHub-decides-access release

The upgrade's cleanup is a command of the release you upgrade to. `lore-api` is stopped while the cleanup runs: it scales the `lore-api` Deployment to zero and waits until no `lore-api` pod is running, as the rollback below does. Everyone signs in again afterwards, and every token minted through Lore is minted again.

1. Run the cleanup command from the new release's image, with the same service account and database settings as the rollback command: `node dist/work/auth/upgrade-cleanup-cli.js`.
2. Wait for it to finish. Do not go on while it is running or after it has failed; fix the cause and run it again.

The release keeps the OAuth App's client id and secret (`secrets.githubOAuth`), so an older release you roll back to still signs people in through the OAuth App.

## Roll back from the GitHub-decides-access release

The rollback step is a command of the release you upgraded to, so run it before you install the older release. It scales the `lore-api` Deployment to zero and waits until no `lore-api` pod is running. Only then does it end every session, revoke every token minted since the upgrade, and delete every stored GitHub token. If a pod is still running when the wait ends, it fails and changes nothing.

1. Run the rollback command from the upgraded release's image, with a service account that may scale the Deployment and list its pods and has the database settings `lore-api` uses. It scales the Deployment `lore-api` in the namespace `lore-api`; set `LORE_DEPLOYMENT_NAME` or `LORE_NAMESPACE` if yours are named differently: `node dist/work/auth/rollback-cleanup-cli.js`.
2. Wait for it to finish. Do not go on while it is running or after it has failed; fix the cause (usually a pod that will not stop) and run it again.
3. Only when it has finished, install the older release with `helm upgrade`.

Everyone signs in again after a rollback, and every token minted since the upgrade stops working. Tokens minted before the upgrade keep working.
