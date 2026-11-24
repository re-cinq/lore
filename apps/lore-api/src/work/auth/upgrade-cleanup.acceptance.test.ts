import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

const KUBE_TOKEN = "kube-sa-token-step3";
const NAMESPACE = "lore-api";
const DEPLOYMENT_NAME = "lore-api";
const STARTED_AT = new Date("2026-11-23T08:00:00.000Z");
const EARLIER_REVOKED_AT = new Date("2026-11-23T09:00:00.000Z");
const REVOKED_AT_NOW = new Date("2026-11-24T10:00:00.000Z");

const originalEnv = { ...process.env };

interface TokenRecord {
  id: string;
  name: string;
  rawToken: string;
  tokenHash: string;
  scopes: string[];
  kind: "user" | "service" | "ci";
  login: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  repos: string[];
  githubRepoIds: string[] | null;
  githubId: number | null;
  githubRepoId: string | null;
  membershipCheckedAt: Date | null;
  reposRefreshedAt: Date | null;
  startedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsed: Date | null;
}

interface KubeServerConfig {
  podSnapshots: string[][];
  podsStatus?: number;
  scaleStatus?: number;
  events: string[];
}

const activeServers: Server[] = [];

describe("Step 3 upgrade cleanup (FR-060, FR-061, FR-333, FR-334)", () => {
  beforeEach(() => {
    delete process.env.GITHUB_ORG;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };

    while (activeServers.length > 0) {
      const server = activeServers.pop();

      if (server) {
        await closeServer(server);
      }
    }
  });

  it("waits until zero lore-api pods are running and then ends every pre-upgrade session and revokes every pre-upgrade minted token while leaving Step 3 and CI rows intact", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [["lore-api-old-1"], ["lore-api-old-1"], []],
      events,
    });
    const store = createTokenStore(events, [
      makeTokenRecord({
        id: "pre-session-1",
        rawToken: "lore_pre_session_1",
        kind: "user",
        login: "alice",
        githubId: null,
      }),
      makeTokenRecord({
        id: "pre-minted-1",
        rawToken: "lore_pre_minted_1",
        kind: "service",
        githubId: null,
      }),
      makeTokenRecord({
        id: "pre-revoked-1",
        rawToken: "lore_pre_revoked_1",
        kind: "service",
        githubId: null,
        revokedAt: EARLIER_REVOKED_AT,
      }),
      makeTokenRecord({
        id: "step3-session-1",
        rawToken: "lore_step3_session_1",
        kind: "user",
        login: "bob",
        githubId: 4242,
        membershipCheckedAt: REVOKED_AT_NOW,
      }),
      makeTokenRecord({
        id: "step3-minted-1",
        rawToken: "lore_step3_minted_1",
        kind: "service",
        login: "bob",
        githubId: 4242,
        membershipCheckedAt: REVOKED_AT_NOW,
      }),
      makeTokenRecord({
        id: "ci-token-1",
        rawToken: "lore_ci_token_1",
        kind: "ci",
        githubId: null,
        githubRepoId: "555",
      }),
    ]);

    await runUpgradeCleanup({
      pool: store.pool,
      kubernetesApiUrl,
      kubernetesToken: KUBE_TOKEN,
      namespace: NAMESPACE,
      deploymentName: DEPLOYMENT_NAME,
      waitTimeoutMs: 2000,
      pollIntervalMs: 10,
    });

    expect(summarizeCleanupOutcome(events, store)).toEqual({
      polledRunningBeforeZero: true,
      revokedAfterZeroPods: true,
      preSessionRevoked: true,
      preMintedRevoked: true,
      alreadyRevokedPreserved: true,
      step3SessionActive: true,
      step3MintedActive: true,
      ciTokenActive: true,
    });
  });

  it("fails and ends no session and revokes no token when a lore-api pod is still running after its wait", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [["lore-api-still-running"]],
      events,
    });
    const store = createTokenStore(events, [
      makeTokenRecord({
        id: "pre-session-2",
        rawToken: "lore_pre_session_2",
        kind: "user",
        login: "alice",
        githubId: null,
      }),
      makeTokenRecord({
        id: "pre-minted-2",
        rawToken: "lore_pre_minted_2",
        kind: "service",
        githubId: null,
      }),
    ]);
    const failureMessage = await captureRejection(() =>
      runUpgradeCleanup({
        pool: store.pool,
        kubernetesApiUrl,
        kubernetesToken: KUBE_TOKEN,
        namespace: NAMESPACE,
        deploymentName: DEPLOYMENT_NAME,
        waitTimeoutMs: 60,
        pollIntervalMs: 10,
      }),
    );

    expect({
      rejectedWithPodReason: /pod|running|timeout/i.test(failureMessage),
      dbWritesCount: store.dbWriteCount(),
      preSessionRevoked: store.rowById("pre-session-2").revokedAt !== null,
      preMintedRevoked: store.rowById("pre-minted-2").revokedAt !== null,
    }).toEqual({
      rejectedWithPodReason: true,
      dbWritesCount: 0,
      preSessionRevoked: false,
      preMintedRevoked: false,
    });
  });

  it("fails and touches no database rows when the Kubernetes pod check fails", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [[]],
      podsStatus: 500,
      events,
    });
    const store = createTokenStore(events, [
      makeTokenRecord({
        id: "pre-session-3",
        rawToken: "lore_pre_session_3",
        kind: "user",
        login: "alice",
        githubId: null,
      }),
      makeTokenRecord({
        id: "pre-minted-3",
        rawToken: "lore_pre_minted_3",
        kind: "service",
        githubId: null,
      }),
    ]);
    const failureMessage = await captureRejection(() =>
      runUpgradeCleanup({
        pool: store.pool,
        kubernetesApiUrl,
        kubernetesToken: KUBE_TOKEN,
        namespace: NAMESPACE,
        deploymentName: DEPLOYMENT_NAME,
        waitTimeoutMs: 100,
        pollIntervalMs: 10,
      }),
    );

    expect({
      rejected: failureMessage.length > 0,
      dbWritesCount: store.dbWriteCount(),
      preSessionRevoked: store.rowById("pre-session-3").revokedAt !== null,
      preMintedRevoked: store.rowById("pre-minted-3").revokedAt !== null,
    }).toEqual({
      rejected: true,
      dbWritesCount: 0,
      preSessionRevoked: false,
      preMintedRevoked: false,
    });
  });
});

async function captureRejection(
  action: () => Promise<unknown>,
): Promise<string> {
  try {
    await action();

    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function summarizeCleanupOutcome(
  events: string[],
  store: ReturnType<typeof createTokenStore>,
) {
  const lastPollIndex = events.lastIndexOf("pods:1");
  const zeroPodsIndex = events.indexOf("pods:0");
  const dbRevokeIndex = events.indexOf("db:revoke");
  const earlierRevoked = store.rowById("pre-revoked-1").revokedAt;

  return {
    polledRunningBeforeZero:
      lastPollIndex >= 0 && lastPollIndex < zeroPodsIndex,
    revokedAfterZeroPods: zeroPodsIndex >= 0 && zeroPodsIndex < dbRevokeIndex,
    preSessionRevoked: store.rowById("pre-session-1").revokedAt !== null,
    preMintedRevoked: store.rowById("pre-minted-1").revokedAt !== null,
    alreadyRevokedPreserved:
      earlierRevoked?.getTime() === EARLIER_REVOKED_AT.getTime(),
    step3SessionActive: store.rowById("step3-session-1").revokedAt === null,
    step3MintedActive: store.rowById("step3-minted-1").revokedAt === null,
    ciTokenActive: store.rowById("ci-token-1").revokedAt === null,
  };
}

function startKubeApiServer(config: KubeServerConfig): Promise<string> {
  const state = { pollIndex: 0 };
  const server = createServer((req, res) => {
    void handleKubeRequest(req, res, config, state);
  });

  activeServers.push(server);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (!address || typeof address === "string") {
        reject(new Error("expected TCP server address"));

        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);

        return;
      }
      resolve();
    });
  });
}

async function handleKubeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: KubeServerConfig,
  state: { pollIndex: number },
): Promise<void> {
  if (req.headers.authorization !== `Bearer ${KUBE_TOKEN}`) {
    writeJson(res, 401, { kind: "Status", status: "Failure", code: 401 });

    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (isScalePatch(req.method, url.pathname)) {
    await respondToScalePatch(req, res, config);

    return;
  }

  if (isPodListRequest(req.method, url)) {
    respondToPodList(res, config, state);

    return;
  }
  writeJson(res, 404, { kind: "Status", status: "Failure", code: 404 });
}

function isScalePatch(method: string | undefined, pathname: string): boolean {
  if (method !== "PATCH") {
    return false;
  }
  const scalePath = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/${DEPLOYMENT_NAME}/scale`;
  const deploymentPath = `/apis/apps/v1/namespaces/${NAMESPACE}/deployments/${DEPLOYMENT_NAME}`;

  return pathname === scalePath || pathname === deploymentPath;
}

function isPodListRequest(method: string | undefined, url: URL): boolean {
  const podsPath = `/api/v1/namespaces/${NAMESPACE}/pods`;

  if (method !== "GET" || url.pathname !== podsPath) {
    return false;
  }
  const selector = url.searchParams.get("labelSelector") ?? "";

  return selector.includes("app=lore-api");
}

async function respondToScalePatch(
  req: IncomingMessage,
  res: ServerResponse,
  config: KubeServerConfig,
): Promise<void> {
  if (config.scaleStatus && config.scaleStatus >= 400) {
    writeJson(res, config.scaleStatus, { kind: "Status", status: "Failure" });

    return;
  }
  const body = await readJsonBody(req);

  if (scaledToZero(body)) {
    config.events.push("scale:0");
  }
  writeJson(res, 200, {
    apiVersion: "autoscaling/v1",
    kind: "Scale",
    spec: { replicas: 0 },
  });
}

function scaledToZero(body: unknown): boolean {
  if (Array.isArray(body)) {
    return body.some(isJsonPatchReplicasZero);
  }
  const patch = body as { spec?: { replicas?: unknown } };

  return patch?.spec?.replicas === 0;
}

function isJsonPatchReplicasZero(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) {
    return false;
  }
  const op = entry as { path?: string; value?: unknown };

  return op.path === "/spec/replicas" && op.value === 0;
}

function respondToPodList(
  res: ServerResponse,
  config: KubeServerConfig,
  state: { pollIndex: number },
): void {
  if (config.podsStatus && config.podsStatus >= 400) {
    writeJson(res, config.podsStatus, { kind: "Status", status: "Failure" });

    return;
  }
  const index = Math.min(state.pollIndex, config.podSnapshots.length - 1);

  state.pollIndex += 1;
  const podNames = config.podSnapshots[index] ?? [];

  config.events.push(`pods:${podNames.length}`);
  writeJson(res, 200, {
    apiVersion: "v1",
    kind: "PodList",
    items: podNames.map((name) => ({
      metadata: { name, namespace: NAMESPACE },
      status: { phase: "Running" },
    })),
  });
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");

      resolve(text ? JSON.parse(text) : {});
    });
    req.on("error", reject);
  });
}

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  res.writeHead(statusCode, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function makeTokenRecord(input: {
  id: string;
  rawToken: string;
  kind: "user" | "service" | "ci";
  githubId: number | null;
  login?: string | null;
  githubRepoId?: string | null;
  revokedAt?: Date | null;
  membershipCheckedAt?: Date | null;
}): TokenRecord {
  const tokenHash = createHash("sha256").update(input.rawToken).digest("hex");

  return {
    id: input.id,
    name: input.id,
    rawToken: input.rawToken,
    tokenHash,
    scopes: ["read", "write", "admin"],
    kind: input.kind,
    login: input.login ?? null,
    displayName: input.login ?? null,
    avatarUrl: null,
    repos: [],
    githubRepoIds: null,
    githubId: input.githubId,
    githubRepoId: input.githubRepoId ?? null,
    membershipCheckedAt: input.membershipCheckedAt ?? null,
    reposRefreshedAt: STARTED_AT,
    startedAt: STARTED_AT,
    expiresAt: null,
    revokedAt: input.revokedAt ?? null,
    lastUsed: null,
  };
}

function createTokenStore(events: string[], initialRows: TokenRecord[]) {
  const state = {
    rows: initialRows.map((row) => ({ ...row })),
    writes: 0,
    txSnapshot: null as TokenRecord[] | null,
  };
  const execute = (sql: string, params: unknown[] = []) =>
    Promise.resolve(routeTokenSql(state, events, sql, params));
  const client = { query: execute, release: () => undefined };
  const pool = {
    query: execute,
    connect: async () => client,
  } as unknown as Pool;

  return {
    pool,
    dbWriteCount: () => state.writes,
    rowById: (id: string) => findRowById(state.rows, id),
  };
}

function findRowById(rows: TokenRecord[], id: string): TokenRecord {
  const found = rows.find((row) => row.id === id);

  enforceTrue(found, Error, `missing token row ${id}`);

  return found;
}

function routeTokenSql(
  state: {
    rows: TokenRecord[];
    writes: number;
    txSnapshot: TokenRecord[] | null;
  },
  events: string[],
  sql: string,
  params: unknown[],
) {
  const trimmed = sql.trim();

  if (/^(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(trimmed)) {
    return handleTransactionSql(state, trimmed);
  }

  if (sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
    return lookupTokenRow(state.rows, String(params[0] ?? ""));
  }

  if (sql.includes("FROM lore.repos")) {
    return lookupRepoRow(String(params[0] ?? ""));
  }

  return handleWriteSql(state, events, sql, params);
}

function handleTransactionSql(
  state: { rows: TokenRecord[]; txSnapshot: TokenRecord[] | null },
  trimmed: string,
) {
  if (/^BEGIN\b/i.test(trimmed)) {
    state.txSnapshot = state.rows.map((row) => ({ ...row }));
  }

  if (/^COMMIT\b/i.test(trimmed)) {
    state.txSnapshot = null;
  }

  if (/^ROLLBACK\b/i.test(trimmed) && state.txSnapshot) {
    state.rows.splice(0, state.rows.length, ...state.txSnapshot);
    state.txSnapshot = null;
  }

  return { rows: [], rowCount: 0 };
}

function lookupRepoRow(githubId: string) {
  if (githubId !== "555") {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [{ full_name: "acme/ci-repo", github_id: "555" }],
    rowCount: 1,
  };
}

function handleWriteSql(
  state: { rows: TokenRecord[]; writes: number },
  events: string[],
  sql: string,
  params: unknown[],
) {
  if (sql.includes("UPDATE pipeline.api_tokens")) {
    state.writes += 1;
    events.push("db:revoke");

    return applyRevocationUpdate(state.rows, sql, params);
  }

  if (sql.includes("DELETE FROM")) {
    state.writes += 1;

    return { rows: [], rowCount: 0 };
  }

  return { rows: [], rowCount: 0 };
}

function lookupTokenRow(rows: TokenRecord[], tokenHash: string) {
  const row = rows.find(
    (entry) => entry.tokenHash === tokenHash && entry.revokedAt === null,
  );

  if (!row) {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        id: row.id,
        scopes: row.scopes,
        kind: row.kind,
        login: row.login,
        displayName: row.displayName,
        avatarUrl: row.avatarUrl,
        repos: row.repos,
        github_repo_ids: row.githubRepoIds,
        github_id: row.githubId,
        githubRepoId: row.githubRepoId,
        membership_checked_at: row.membershipCheckedAt,
        reposRefreshedAt: row.reposRefreshedAt,
        encryptedTokens: null,
        startedAt: row.startedAt,
        expiresAt: row.expiresAt,
      },
    ],
    rowCount: 1,
  };
}

function applyRevocationUpdate(
  rows: TokenRecord[],
  sql: string,
  params: unknown[],
) {
  if (!/revoked_at\s*=/i.test(sql)) {
    return { rows: [], rowCount: 0 };
  }
  const matched = rows.filter((row) => matchesWhereClause(row, sql, params));

  for (const row of matched) {
    row.revokedAt = REVOKED_AT_NOW;
  }

  return {
    rows: matched.map((row) => ({ id: row.id })),
    rowCount: matched.length,
  };
}

function matchesWhereClause(
  row: TokenRecord,
  sql: string,
  params: unknown[],
): boolean {
  const whereMatch = /\bWHERE\b([\s\S]*?)(?:\bRETURNING\b|$)/i.exec(sql);
  const where = whereMatch ? whereMatch[1] : "";

  if (/\brevoked_at\s+IS\s+NULL\b/i.test(where) && row.revokedAt !== null) {
    return false;
  }

  if (/\bgithub_id\s+IS\s+NULL\b/i.test(where) && row.githubId !== null) {
    return false;
  }

  return matchesKindPredicate(row.kind, where, params);
}

function matchesKindPredicate(
  kind: TokenRecord["kind"],
  where: string,
  params: unknown[],
): boolean {
  const eqMatch = /\bkind\s*=\s*'([^']+)'/i.exec(where);

  if (eqMatch) {
    return kind === eqMatch[1];
  }
  const neqMatch = /\bkind\s*(?:<>|!=)\s*'([^']+)'/i.exec(where);

  if (neqMatch) {
    return kind !== neqMatch[1];
  }

  return matchesKindListPredicate(kind, where, params);
}

function matchesKindListPredicate(
  kind: TokenRecord["kind"],
  where: string,
  params: unknown[],
): boolean {
  const inMatch = /\bkind\s+IN\s*\(([^)]+)\)/i.exec(where);

  if (inMatch) {
    const allowed = [...inMatch[1].matchAll(/'([^']+)'/g)].map(
      (match) => match[1],
    );

    return allowed.includes(kind);
  }
  const anyMatch = /\bkind\s*=\s*ANY\s*\(\s*\$(\d+)/i.exec(where);

  if (anyMatch) {
    const list = params[Number(anyMatch[1]) - 1];

    return Array.isArray(list) && list.includes(kind);
  }

  return true;
}
