---
title: Run Lore locally and find your way around
description: How a contributor runs the whole Lore stack on one machine, signs in to the local web UI, runs the database tests safely, and where each part of the code lives.
sidebar:
  order: 2
---

This page is for people who change Lore's own code. It takes you from a clone to a running local stack, then shows where each part of the code lives. The pull request checklist is in [CONTRIBUTING.md](https://github.com/re-cinq/lore/blob/main/CONTRIBUTING.md) and the full code conventions are in [CLAUDE.md](https://github.com/re-cinq/lore/blob/main/CLAUDE.md).

To use Lore from Claude Code against an install that already runs, you need none of this. See [Connect Claude Code](/lore/use/connect-claude-code/).

## Run the whole stack in three commands

```bash
npm install
npm run dev-setup
npm start
```

From a fresh clone these three commands are the whole path. The sections below say what each one does and what it needs.

### What you need installed

| Tool | Needed for |
| --- | --- |
| Node.js 22 or newer | the npm workspaces (the root `package.json` asks for `>=22`) |
| `docker` with `docker compose` v2 | the Postgres and Dgraph containers |
| `claude` | `claude setup-token`, which makes the agent's model credential |
| `lsof` | optional. `npm start` uses it to stop a stale instance that still holds a port, and warns when it is missing |

`npm run dev-setup` checks for `docker`, `docker compose` v2 and `claude`, and lists every one that is missing before it stops.

You need Go only to work on `apps/lore-code-trace`. You need minikube only for the optional agent layer (see [Add the floor for agent runs](#add-the-floor-for-agent-runs)). Neither `kubectl` nor `helm` is used by `npm start`: the local schema script puts a stand-in `kubectl` on its own `PATH` that runs each command in the Postgres container.

### 1. Install the dependencies

`npm install` installs the workspaces. `npm start` does not do this for you. It does install `apps/web-ui` on its first run, because the web UI has its own lockfile and is not a workspace.

### 2. Fill in your credentials with `npm run dev-setup`

`npm run dev-setup` runs `scripts/dev-setup.sh`. It is interactive, because it asks for credentials a machine cannot make up, and it changes nothing outside your machine. It creates the root `.env.local` from `.env.local.example` if there is none, then fills the gaps.

| Variable | What it is |
| --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN` | the agent's model credential. The script runs `claude setup-token` and asks you to paste the token, so runs on your laptop bill your subscription. An `ANTHROPIC_API_KEY` in the same file wins over it |
| `GITHUB_TOKEN` | a personal access token with `repo` scope, which agent pods clone and push with. Not asked for when a GitHub App (`GITHUB_APP_ID`) is configured, because the App is used first |
| `GHCR_TOKEN` | a personal access token with `read:packages`, to pull the agent image from ghcr.io |
| `GHCR_USER` | your GitHub login, offered from `gh api user` when the GitHub CLI is signed in |

When your `gcloud` login can read the project's Secret Manager, the script offers to import the ghcr pair and the GitHub App from there instead. It asks first and never imports the Anthropic API key, because an API key would move laptop runs off your subscription.

A value that is already set is never overwritten, so you can run the script again after you add a tool or a token.

### 3. Start everything with `npm start`

`npm start` runs `scripts/dev/start.tsx`. It reads one file, the root `.env.local`. It ignores `apps/web-ui/.env.local` and warns when that file exists.

`LORE_API_URL` in `.env.local` picks the mode.

| `LORE_API_URL` | What starts |
| --- | --- |
| unset, or a `localhost` address | the whole stack |
| any other address | only the web UI, against that lore-api (see [Run only the web UI](#run-only-the-web-ui-against-a-deployed-lore-api)) |

In local mode it runs these steps in order and prints a fix beside any step that fails:

1. Checks `docker` and `docker compose` v2.
2. Brings up Postgres (pgvector) and Dgraph from `infra/compose.yaml` and waits until both are healthy. Their data lives in the git-ignored `.lore-pgdata/` and `.lore-dgraphdata/` folders.
3. Applies the Postgres schema and migrations with `scripts/infra/setup-local-schema.sh`. The Dgraph schema is applied only when `LORE_DGRAPH_HTTP` is set in `.env.local`.
4. Installs the web UI's dependencies on the first run.
5. Builds the workspace packages with `npm run build`.
6. Frees the ports it needs from a stale instance and names each process it stopped.
7. Checks the environment and warns about what is missing, such as the sign-in settings below.

Then it starts every service with live reload, plus a `tsc --watch` for each TypeScript package. On a terminal it shows a dashboard.

| Key | Does |
| --- | --- |
| `↑` / `↓` (or `k` / `j`) | select a service |
| `enter` (or `l`) | show the selected service's log |
| `a` | show all logs |
| `r` | restart the selected service |
| `q` | quit |

Without a terminal (in CI, through a pipe, or with `LORE_DEV_PLAIN=1`) it prints plain `[lore]` lines and puts `[name]` in front of each service's output. Ctrl-C stops everything in both cases.

### The ports

| Component | Address |
| --- | --- |
| web UI | `http://localhost:3000` |
| lore-api | `http://localhost:3001` |
| MCP gateway and skills registry | `http://localhost:3002` |
| stations | `http://localhost:3004` |
| Postgres | `localhost:5432` |
| Dgraph, HTTP and gRPC | `localhost:8081` and `localhost:9080` |
| the floor, when present | `http://localhost:8180` |

The stdio MCP server in `apps/mcp-server` is built but not run as a service: Claude Code starts it when it needs it. The `:3002` entry is the same program in HTTP gateway mode. It serves the skills a run pod fetches when it starts and the MCP endpoint agent pods call.

### Add the floor for agent runs

Agent runs need [the floor](https://re-cinq.github.io/floor/start/what-is-floor/), the engine that runs Lore's assembly lines. Without it the stack runs and the dashboard shows the floor row as not found.

1. Clone [re-cinq/floor](https://github.com/re-cinq/floor) beside your `lore` folder, or set `FLOOR_DIR` in `.env.local` to where it is.
2. Set it up as its own docs say: [Install](https://re-cinq.github.io/floor/reference/install/) and [First run](https://re-cinq.github.io/floor/tutorials/first-run/).
3. For agent pods on your machine, run the floor's `npm run minikube-setup` once. It puts the [ai-agent-subsystem](https://re-cinq.github.io/ai-agent-subsystem/concepts/overview/) on a minikube cluster (see the subsystem's [Local cluster](https://re-cinq.github.io/ai-agent-subsystem/setup/local-cluster/) page) and needs `GHCR_USER`, `GHCR_TOKEN` and a Claude credential in the floor's own `.env.local`.

From then on Lore's `npm start` runs the floor's `npm start` too, and the dashboard shows `floor`, `floor-postgres`, `minikube` and `ai-subsystem` rows. It gives lore-api and stations the variables the floor pipelines need.

| Variable | Default |
| --- | --- |
| `FLOOR_API_URL` | `http://localhost:8180` (the port follows `FLOOR_PORT`) |
| `FLOOR_SERVICE_TOKEN` | `floor-dev-token` |
| `LORE_AGENT_IMAGE` | `ghcr.io/re-cinq/lore-agent:latest` |
| `LORE_SKILLS_URL` | `http://host.minikube.internal:3002/skills` |
| `LORE_MCP_URL` | `http://host.minikube.internal:3002/mcp` |

A value you set in `.env.local` wins over each default. `LORE_DEV_FLOOR=0` runs Lore without the floor even when the checkout is there. Ctrl-C stops the floor's own processes, and its Postgres and minikube keep running.

### Run only the web UI against a deployed lore-api

Set `LORE_API_URL` in `.env.local` to the address of a deployed lore-api and run `npm start`. Only the web UI starts, on `:3000`, with no docker and no build. You sign in through that lore-api. The launcher calls its `GET /healthz` and warns, without stopping, when it does not answer.

## Sign in to the local web UI

lore-api runs the web UI's sign-in through a GitHub App's OAuth client, so you need a GitHub App of your own once.

1. Create a GitHub App at https://github.com/settings/apps with **New GitHub App**:
   - **Homepage URL**: `http://localhost:3000`
   - **Callback URL**: `http://localhost:3001/api/auth/callback`
   - **Expire user authorization tokens**: on
   - **Webhook**: off
   - **Organization permissions**, **Members**: Read-only
2. Create it, copy the **Client ID**, and click **Generate a new client secret**.
3. Put them in the root `.env.local`, with a key that encrypts the GitHub tokens lore-api stores and the organization whose members may sign in:

   ```bash
   GITHUB_APP_CLIENT_ID=...
   GITHUB_APP_CLIENT_SECRET=...
   LORE_USER_TOKEN_ENCRYPTION_KEY=...   # openssl rand -hex 32
   GITHUB_ORG=your-org
   ```

4. Install the App on that organization, restart `npm start`, and click **Sign in with GitHub**.

With no organization set (`GITHUB_ORGS` or `GITHUB_ORG`), nobody can sign in. The callback URL must match exactly, or GitHub answers with a `redirect_uri` error. The web UI itself needs none of these values.

## Useful commands

| Command | Does |
| --- | --- |
| `npm run services:up` / `npm run services:down` | start or stop Postgres and Dgraph with compose |
| `npm run db:up` / `npm run db:down` | start or remove the Postgres container on its own |
| `npm run db:schema` | apply the Postgres schema and migrations |
| `npm run dgraph:schema` | apply the Dgraph schema |
| `ss -lptn 'sport = :3002'` | show what holds a port |

`db:up` and `dgraph:up` use a bare `docker run`, with the same container names and data folders as compose. Compose does not adopt a container it did not create, so the next `npm start` then fails with `Conflict. The container name "/lore-postgres" is already in use`. Prefer `services:up`. If you hit the conflict, run `docker rm -f lore-postgres lore-dgraph` and start again. Your data stays, because it is in the data folder and not in the container.

`npm start` stops every service it launched as a whole process group, and frees a port that is still held on the next start.

## How the local schema is applied

`scripts/infra/setup-local-schema.sh` creates the `lore` and `lore_ui` roles, the pgvector extension and every schema. It does this by running the same `setup-*.sh` scripts a cluster uses, with a stand-in `kubectl` that runs their commands in the Postgres container, so the SQL lives in one place. It then applies the migrations in `deploy/chart/charts/ui-helm/migrations/` the way the Helm hook does on a cluster: in filename order, one transaction per file, skipping the ones already recorded in `lore.schema_migrations`.

## Work in a git worktree

Run `scripts/worktree-bootstrap.sh` once in each new worktree. A fresh worktree has no `node_modules` and no built workspace packages, so module resolution walks up into the main checkout's install, and `eslint` or `tsc` fail or pass against stale code. The SessionStart hook in `.claude/settings.json` runs the script for you when the checkout has no `node_modules` yet.

`tsc` reads the workspace packages through their built `dist`, while vitest reads their source. After you edit `libs/*/src`, run the script again before you trust a package-level `tsc --noEmit`. It rebuilds the stale packages and their dependents. [CONTRIBUTING.md](https://github.com/re-cinq/lore/blob/main/CONTRIBUTING.md#working-in-a-git-worktree) lists the traps in detail.

## Run the database tests without touching your data

The suites that write to Postgres also delete and truncate what they wrote, so they never use the database `npm start` runs. They take their connection from `testDatabase()` in [`libs/shared/src/lib/test-database.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/lib/test-database.ts) and skip, naming the reason, unless you opt in.

| Opt-in | Effect |
| --- | --- |
| `LORE_TEST_DATABASE=1` | the suites connect to `PGHOST` / `PGPORT` |
| a `PGDATABASE` that ends in `_test` | the same |
| neither | the suites skip, and any pg client a test builds itself fails at `connect` |

To run them, start a throwaway Postgres on another port and point the `PG*` variables at it:

```bash
PGPORT=55432 PGDATABASE=lore_test npm test -w @re-cinq/lore-shared
```

Every Node workspace's vitest config loads `tools/vitest/test-database-guard.ts`, which makes a pg client's `connect` fail unless you opted in or the client names a `_test` database. lore-api's integration suite (`npx vitest run --config vitest.integration.config.ts` in `apps/lore-api`) stops in its global setup unless `LORE_TEST_DATABASE=1` is set or `LORE_DB_NAME` ends in `_test`. A new database-backed suite takes its settings from `testDatabase()` and does not read `PG*` with defaults of its own.

Tests never need a build: every package's vitest config resolves `@re-cinq/lore-*` imports to the package's source.

## Starting over from scratch

To test the setup path end to end again, tear the local stack down:

```bash
docker rm -f lore-postgres lore-dgraph
rm -f .env.local
docker run --rm -v "$PWD:/work" alpine:3.20 \
  sh -c 'rm -rf /work/.lore-pgdata /work/.lore-dgraphdata'
```

The containers write the data folders as root, so a plain `rm -rf` fails with `Permission denied`. The throwaway container removes them without sudo. This also fixes a step that fails on a root-owned `.lore-pgdata` left by an older image. Back up `.env.local` first if its credentials are hard to make again.

## Where the code lives

```text
lore/
├── apps/
│   ├── lore-api/          remote REST backend (/api/*), the sign-in, GitHub's webhooks
│   ├── stations/          service stations, scheduled sweeps, the event drain, Lore's floor stations
│   ├── mcp-server/        local stdio MCP adapter, and the lore-mcp HTTP gateway for agent pods
│   ├── web-ui/            Next.js web UI (own lockfile, not a workspace)
│   ├── agent-image/       the image agent pods work in
│   ├── lore-code-trace/   Go binary that runs a repository's tests in CI and posts the trace
│   └── vscode-extension/  VS Code extension (spec and code highlighting)
├── libs/
│   ├── shared/            @re-cinq/lore-shared: domain models, ports, adapters, shared work
│   ├── server-core/       @re-cinq/lore-server-core: logic both deployables import
│   ├── assembly-lines/    @re-cinq/lore-assembly-lines: the floor pipeline files
│   └── sdk/               @re-cinq/lore-sdk: the typed client, published to npm
├── deploy/
│   ├── chart/             the lore-platform umbrella chart and its subcharts
│   ├── install/           the lore-install chart a release publishes
│   ├── databases/         the lore-databases chart
│   └── clusters/          the values file the project's own cluster deploys from
├── infra/                 compose.yaml for local Postgres and Dgraph, chart values for CI
├── website/               this documentation site (Astro Starlight, own packages)
├── scripts/               install.sh, lore-doctor, dev launcher, CI and infra scripts
├── tools/                 vitest helpers and ESLint canaries
├── adrs/                  architecture decision records (MADR)
├── specs/                 feature specs (spec, plan, tasks, contracts)
├── docs/                  guides the site's install pages are made from
└── .github/workflows/     CI, image builds, release, npm publish
```

`runbooks/` and `teams/` hold one file or folder each. `graveyard/` keeps retired documents for history and is not indexed by Lore.

The npm workspaces are `libs/*` plus `apps/lore-api`, `apps/stations`, `apps/mcp-server` and `apps/vscode-extension`, each named in the root `package.json`. `apps/web-ui` and `website/` have lockfiles of their own, and `apps/lore-code-trace` is a Go module.

Each app and library has a README with its responsibilities and boundaries:

| Part | README |
| --- | --- |
| lore-api | [apps/lore-api](https://github.com/re-cinq/lore/blob/main/apps/lore-api/README.md) |
| stations | [apps/stations](https://github.com/re-cinq/lore/blob/main/apps/stations/README.md) |
| MCP server | [apps/mcp-server](https://github.com/re-cinq/lore/blob/main/apps/mcp-server/README.md) |
| web UI | [apps/web-ui](https://github.com/re-cinq/lore/blob/main/apps/web-ui/README.md) |
| lore-code-trace | [apps/lore-code-trace](https://github.com/re-cinq/lore/blob/main/apps/lore-code-trace/README.md) |
| VS Code extension | [apps/vscode-extension](https://github.com/re-cinq/lore/blob/main/apps/vscode-extension/README.md) |
| shared | [libs/shared](https://github.com/re-cinq/lore/blob/main/libs/shared/README.md) |
| server-core | [libs/server-core](https://github.com/re-cinq/lore/blob/main/libs/server-core/README.md) |
| assembly-lines | [libs/assembly-lines](https://github.com/re-cinq/lore/blob/main/libs/assembly-lines/README.md) |
| SDK | [libs/sdk](https://github.com/re-cinq/lore/blob/main/libs/sdk/README.md) |
| charts | [deploy](https://github.com/re-cinq/lore/blob/main/deploy/README.md) |

How the deployables fit together is on [Architecture](/lore/contribute/architecture/).

## The technologies

| Part | Built with |
| --- | --- |
| lore-api, stations | TypeScript, `@hapi/hapi`, Zod, `pg`, Octokit |
| MCP server | TypeScript, `@modelcontextprotocol/sdk`, Zod |
| Web UI | Next.js, signed in through lore-api with a session cookie |
| Database | PostgreSQL with pgvector, run by CloudNativePG on a cluster |
| Search | HNSW vector search and BM25 keyword search, fused with Reciprocal Rank Fusion |
| Code parsing | web-tree-sitter |
| Embeddings | the provider `LORE_EMBEDDING_PROVIDER` names (Vertex AI `text-embedding-005` or an OpenAI-compatible one) |
| Observability | OpenTelemetry traces and Prometheus metrics |
| Deployment | Helm charts, deployed by Argo CD or Flux |

Two rules decisions are measured against: no long-lived credentials anywhere (Workload Identity on a cluster, `gcloud auth` on a laptop), and developers reach Lore through its MCP server, never straight to agents or databases. Architecture decisions are recorded as ADRs in [adrs/](https://github.com/re-cinq/lore/tree/main/adrs).

## Your development workflow

Use the `/lore-feature` skill to start or continue a feature. It walks you through spec, plan, tasks and implementation. When you open a pull request, `/lore-pr` drafts its description from your spec and changed files against `.github/PULL_REQUEST_TEMPLATE.md`. When a branch implements a feature described in `specs/<name>/spec.md`, update that spec's `| Status |` row in the same branch.
