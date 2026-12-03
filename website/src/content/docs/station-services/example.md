---
title: A complete example
description: One small station service, runnable as written. A poller that starts a line for new GitHub issues through lore-api, one service station of that line, the line and its agent in the pack, the Kubernetes Deployment with both tokens, and the install values.
sidebar:
  order: 5
  label: A complete example
---

This needs a release newer than 2.3.0.

`acme-stations` watches the repository `acme/shop` on the GitHub host `ghe.acme.example`. For every open issue labelled `intake`, its poller starts the line `request-intake` through lore-api, with the issue's author as the run's starter. The line's first station, `request-load`, is served by the same process: it writes the issue's title and body as a file. The line's second station is an agent that reads that file and the repository, which it clones with the credential lore-api gives the run.

Every name below is the example's. Replace `acme`, `acme/shop`, `ghe.acme.example`, `acme-stations`, `request-intake` and the image with your own.

## The service

```text
acme-stations/
  package.json
  tsconfig.json
  Dockerfile
  src/
    index.ts
    config.ts
    poller.ts
    clients/floor.ts
    clients/github.ts
    stations/request-load.ts
  k8s/acme-stations.yaml
```

Run `npm install` once to write `package-lock.json`, then build the image from the Dockerfile.

`package.json`:

```json
{
  "name": "acme-stations",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@re-cinq/floor-client": "^0.12.0",
    "@re-cinq/floor-station": "^0.12.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "typescript": "^5.9.3"
  },
  "engines": { "node": ">=22" }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src"]
}
```

`src/config.ts` reads every setting from the environment:

```ts
// Every setting comes from the environment: the ConfigMap and the three Secrets of k8s/acme-stations.yaml.
export const config = {
  floorUrl: required("FLOOR_API_URL"),
  floorToken: required("FLOOR_SERVICE_TOKEN"),
  lineStartUrl: required("LORE_LINE_START_URL"),
  lineStartToken: required("LORE_LINE_START_TOKEN"),
  githubHost: required("GITHUB_HOST"),
  githubApiUrl: required("GITHUB_API_URL"),
  githubToken: required("GITHUB_TOKEN"),
  // owner/name of every repository the poller watches, comma-separated.
  repos: listOf(required("INTAKE_REPOS")),
  lineId: optional("INTAKE_LINE_ID", "request-intake"),
  pollSeconds: Number(optional("INTAKE_POLL_SECONDS", "120")),
};

export const LABELS = {
  trigger: "intake",
  started: "intake: started",
  refused: "intake: refused",
} as const;

function required(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`missing environment variable ${name}`);
  }

  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name] || fallback;
}

function listOf(csv: string): string[] {
  return csv
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
```

`src/clients/floor.ts` holds the two clients: `floor` on the floor, `starts` on lore-api. Only `starts` starts a line.

```ts
import {
  createFloorClient,
  serviceToken,
  type Item,
} from "@re-cinq/floor-client";
import { config } from "../config.js";

// The floor itself, for reads such as floor.runs.get(runId). It never starts a
// line: a run started on the floor has no starter Lore knows of, and its agents
// get no git credential. The stations do not use it; defineStation reads
// FLOOR_API_URL and FLOOR_SERVICE_TOKEN itself.
export const floor = createFloorClient({
  url: config.floorUrl,
  token: serviceToken(config.floorToken),
});

// lore-api's start call: the floor's own call, served by Lore, which records who
// started the run. Every line this service starts is started through it.
export const starts = createFloorClient({
  url: config.lineStartUrl,
  token: serviceToken(config.lineStartToken),
});

const STARTED_BY = "acme-stations";

// A repository as the floor names it: <host>/owner/name.
export function floorRepo(repo: string): string {
  return `${config.githubHost}/${repo}`;
}

export function valueItem(ref: string): Item {
  return { kind: "value", ref, by: STARTED_BY };
}

// The repository at a branch, as a git start item names it.
export function gitItem(repo: string, branch: string): Item {
  return { kind: "git", ref: `${floorRepo(repo)}@${branch}`, by: STARTED_BY };
}
```

`src/clients/github.ts` is the service's own GitHub client. It uses the service's own token, never a credential of Lore's:

```ts
import { config } from "../config.js";

export interface Issue {
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  labels: { name: string }[];
  pull_request?: unknown;
}

async function github<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${config.githubApiUrl}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${config.githubToken}`,
      "content-type": "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub ${init.method ?? "GET"} ${path}: ${response.status}`);
  }

  return (await response.json()) as T;
}

export const githubApi = {
  async openIssuesLabelled(repo: string, label: string): Promise<Issue[]> {
    const issues = await github<Issue[]>(
      `/repos/${repo}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`,
    );

    // GitHub lists pull requests among issues; the poller wants issues only.
    return issues.filter((issue) => issue.pull_request === undefined);
  },

  issue(repo: string, issueNumber: number): Promise<Issue> {
    return github<Issue>(`/repos/${repo}/issues/${issueNumber}`);
  },

  async defaultBranch(repo: string): Promise<string> {
    return (await github<{ default_branch: string }>(`/repos/${repo}`))
      .default_branch;
  },

  async addLabels(repo: string, issueNumber: number, labels: string[]): Promise<void> {
    await github(`/repos/${repo}/issues/${issueNumber}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels }),
    });
  },
};
```

`src/poller.ts` starts the line for each new issue and labels the issue `intake: started`, or `intake: refused` on a `403`:

```ts
import { isFloorProblem, type StartedRun } from "@re-cinq/floor-client";
import { config, LABELS } from "./config.js";
import { floorRepo, gitItem, starts, valueItem } from "./clients/floor.js";
import { githubApi, type Issue } from "./clients/github.js";

const MS_PER_SECOND = 1000;
const FORBIDDEN = 403;

// Starts the line once for every open issue labelled `intake` that is neither
// started nor refused yet, every pollSeconds.
export function startPoller(): void {
  const sweep = () =>
    sweepAll().catch((error: unknown) => {
      console.error(`[poller] sweep failed: ${String(error)}`);
    });

  void sweep();
  setInterval(sweep, config.pollSeconds * MS_PER_SECOND);
}

async function sweepAll(): Promise<void> {
  for (const repo of config.repos) {
    const issues = await githubApi.openIssuesLabelled(repo, LABELS.trigger);

    for (const issue of issues.filter(isNew)) {
      await takeIn(repo, issue);
    }
  }
}

function isNew(issue: Issue): boolean {
  return !issue.labels.some(
    ({ name }) => name === LABELS.started || name === LABELS.refused,
  );
}

async function takeIn(repo: string, issue: Issue): Promise<void> {
  try {
    const { run, joined } = await startFor(repo, issue);

    await githubApi.addLabels(repo, issue.number, [LABELS.started]);
    console.log(
      `[poller] ${joined ? "joined" : "started"} run ${run.id} for ${issue.html_url}`,
    );
  } catch (error) {
    await refused(repo, issue, error);
  }
}

async function startFor(repo: string, issue: Issue): Promise<StartedRun> {
  const branch = await githubApi.defaultBranch(repo);

  return starts.lines.start(config.lineId, {
    repo: floorRepo(repo),
    startItems: {
      // The issue whose author Lore takes as the run's starter.
      issue_url: valueItem(issue.html_url),
      issue_number: valueItem(String(issue.number)),
      target: gitItem(repo, branch),
    },
  });
}

// A 403 does not change by itself (the author lacks write access, or the line
// or repository is not allowed), so the issue is labelled and not asked for
// again until someone removes the label. Anything else is tried at the next sweep.
async function refused(repo: string, issue: Issue, error: unknown): Promise<void> {
  if (!isFloorProblem(error)) {
    console.error(`[poller] ${issue.html_url}: ${String(error)}`);

    return;
  }
  console.error(
    `[poller] ${issue.html_url}: ${error.status} ${error.title}: ${error.detail ?? ""}`,
  );

  if (error.status === FORBIDDEN) {
    await githubApi.addLabels(repo, issue.number, [LABELS.refused]);
  }
}
```

`src/stations/request-load.ts` serves the line's service station:

```ts
import { defineStation, type RunningStation } from "@re-cinq/floor-station";
import { githubApi } from "../clients/github.js";

const ISSUE_URL = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/(\d+)$/;

// Serves the station request-load of the line request-intake: writes the issue's title
// and body as the file `request`, which the agent of the next node reads.
export function startRequestLoad(): RunningStation {
  return defineStation("request-load", async (brief, tools) => {
    const match = ISSUE_URL.exec(brief.needs.issue_url ?? "");

    if (!match) {
      return {
        outcome: "failed",
        error: `not an issue address: ${brief.needs.issue_url}`,
      };
    }
    const issue = await githubApi.issue(match[1], Number(match[2]));

    await tools.produce("request", `# ${issue.title}\n\n${issue.body ?? ""}\n`);

    return { outcome: "success" };
  });
}
```

`src/index.ts` starts both:

```ts
import { startPoller } from "./poller.js";
import { startRequestLoad } from "./stations/request-load.js";

// Nothing calls this process: the station claims its visits from the floor and
// the poller asks GitHub. It needs no Service and no ingress.
startRequestLoad();
startPoller();
console.log("[acme-stations] request-load and the poller are running");
```

`Dockerfile`:

```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
CMD ["node", "dist/index.js"]
```

## The line, in your pack

The line and its agent live in your pack, in a folder named like the line. Lore puts them on the floor when it applies the pack.

`request-intake/assembly-line.yaml`:

```yaml
# One run per issue labelled `intake`, started by acme-stations through lore-api.
line:
  id: request-intake
  entry: load
  exit: done
  fail: failed
  args:
    # Added by Lore to every start it makes: the issue's author.
    started_by:
      kind: value
    # The issue the run is for, and whose author started it. One open run per issue.
    issue_url:
      kind: value
      subject: true
    issue_number:
      kind: value
    # The repository at its default branch, which the agent reads.
    target:
      kind: git
  nodes:
    - id: load
      station: request-load
    - id: assess
      station: request-assess
    - id: done
    - id: failed
  edges:
    - from: load
      to: assess
      on: success
    - from: load
      to: failed
      on: failed
    - from: assess
      to: done
      on: success
    - from: assess
      to: failed
      on: failed
stations:
  request-load:
    description: Reads the issue's title and body from GitHub and writes them as the request.
    kind: service
    outcomes:
      - success
      - failed
    needs:
      - name: issue_url
        kind: value
    produces:
      - name: request
        kind: file
  request-assess:
    description: Reads the request against the repository and says whether it fits one story.
    kind: agent
    agent_definition: request-assess
    conversation: new
    outcomes:
      - success
      - failed
    result_required: true
    needs:
      - name: target
        kind: git
        path: target
        access: read
      - name: request
        kind: file
        path: request.md
    produces: []
```

`request-intake/agents/request-assess.md`:

```markdown
---
model: claude-sonnet-5-5
image: ${LORE_AGENT_IMAGE}
timeout_minutes: 15
---
Read /workspace/request.md, a request written as a GitHub issue. The repository it is for is checked out at /workspace/target.

Decide whether the request fits one user story in this repository, and name the parts of the code it touches.

Emit `LORE_NODE_RESULT: {"outcome":"success"}` when you have read both.
Emit `LORE_NODE_RESULT: {"outcome":"failed"}` when /workspace/request.md is empty or holds no request.
```

## The install values

In the values of the `lore-install` chart, the six line-start settings and the floor's network policy:

```yaml
lineStart:
  enabled: true
  repos: [acme/shop]
  clientNamespace: acme-stations

floor:
  apiNetworkPolicy:
    allowedNamespaces: [lore-api, lore-stations, acme-stations]

lore-platform:
  platform:
    lineStart:
      clientNamespace: acme-stations
  lore-api:
    lineStart:
      tokenSecret:
        name: lore-api-line-start-token
      repos: [acme/shop]
```

`acme/shop` must be onboarded to Lore.

## Deploy it

Create the namespace and two Secrets before the upgrade. The chart writes the third, `lore-line-start-token`, into the namespace, so the namespace must exist first:

```bash
kubectl create namespace acme-stations

# The floor's service token, which the station claims its visits with.
kubectl -n acme-stations create secret generic acme-stations-floor \
  --from-literal=token="$(kubectl -n lore-floor get secret floor-api -o jsonpath='{.data.serviceToken}' | base64 -d)"

# Your own GitHub token: Issues read and write, Metadata read, on acme/shop.
kubectl -n acme-stations create secret generic acme-stations-github \
  --from-literal=token="<your GitHub token>"
```

The floor's service token is an administrator's credential for the floor, the same one Lore's own services hold: read [If the floor's service token leaks](/lore/station-services/security/#if-the-floors-service-token-leaks) before you copy it. The copy does not follow a rotation of the floor's token; copy it again after one.

Upgrade Lore with the values above. Then apply the service:

`k8s/acme-stations.yaml`:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: acme-stations
  namespace: acme-stations
data:
  FLOOR_API_URL: http://lore-floor-api.lore-floor.svc.cluster.local:8080
  LORE_LINE_START_URL: http://lore-api.lore-api.svc.cluster.local:3000/api/floor
  GITHUB_HOST: ghe.acme.example
  GITHUB_API_URL: https://ghe.acme.example/api/v3
  INTAKE_REPOS: acme/shop
  INTAKE_LINE_ID: request-intake
  INTAKE_POLL_SECONDS: "120"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: acme-stations
  namespace: acme-stations
spec:
  # One replica: two pollers would start each issue twice (the floor joins the
  # second start to the open run, so it does no harm, but it is wasted work).
  replicas: 1
  selector:
    matchLabels:
      app: acme-stations
  template:
    metadata:
      labels:
        app: acme-stations
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: acme-stations
          image: registry.acme.example/acme-stations:1.0.0
          envFrom:
            - configMapRef:
                name: acme-stations
          env:
            # The floor's service token, copied from Secret floor-api in lore-floor.
            - name: FLOOR_SERVICE_TOKEN
              valueFrom:
                secretKeyRef:
                  name: acme-stations-floor
                  key: token
            # The line-start token, written here by the lore-install chart.
            - name: LORE_LINE_START_TOKEN
              valueFrom:
                secretKeyRef:
                  name: lore-line-start-token
                  key: token
            # Your own GitHub token: reads issues and labels them.
            - name: GITHUB_TOKEN
              valueFrom:
                secretKeyRef:
                  name: acme-stations-github
                  key: token
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
            limits:
              memory: 256Mi
```

```bash
kubectl apply -f k8s/acme-stations.yaml
```

With `secrets.create: false`, create `lore-line-start-token` in `acme-stations` yourself, with the value of `lore-api-line-start-token` in `lore-api`. See [You create it](/lore/station-services/start-a-line/#you-create-it).

## Try it

Open an issue in `acme/shop` as someone with `write` access, and label it `intake`. Within two minutes the service logs `[poller] started run <id> for https://ghe.acme.example/acme/shop/issues/<n>`, the issue gets the label `intake: started`, and the run appears on Lore's run list. Its agent clones `acme/shop` read-only.

An issue opened by someone without `write` access gets the label `intake: refused`, and the service logs `403 starter_below_write`. [When a start is refused](/lore/station-services/troubleshooting/) has every refusal.
