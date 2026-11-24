import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { mintApiToken } from "../tokens/mint-token.js";
import { runRollbackCleanup } from "./rollback-cleanup.js";

const KUBE_TOKEN = "kube-sa-token-rollback";
const NAMESPACE = "lore-api";
const DEPLOYMENT_NAME = "lore-api";
const STARTED_AT = new Date("2026-11-23T08:00:00.000Z");
const EARLIER_REVOKED_AT = new Date("2026-11-23T09:00:00.000Z");
const REVOKED_AT_NOW = new Date("2026-11-24T12:00:00.000Z");

interface TokenRecord {
  id: string;
  name: string;
  tokenHash: string;
  scopes: string[];
  kind: "user" | "service" | "ci";
  login: string | null;
  githubId: number | null;
  releaseKind: string | null;
  revokedAt: Date | null;
  startedAt: Date;
}

interface StoredGithubTokenRecord {
  tokenId: string;
  encryptedTokens: string;
}

interface KubeServerConfig {
  podSnapshots: string[][];
  podsStatus?: number;
  scaleStatus?: number;
  events: string[];
}

const activeServers: Server[] = [];

describe("Step 3 rollback cleanup (FR-063, FR-336, FR-067, FR-068, FR-069)", () => {
  afterEach(async () => {
    while (activeServers.length > 0) {
      const server = activeServers.pop();

      if (server) {
        await closeServer(server);
      }
    }
  });

  it("scales lore-api to zero, waits until zero pods are running, and then ends every session, revokes every token minted since the upgrade, and deletes every stored GitHub token while leaving pre-upgrade non-session tokens intact", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [["lore-api-1"], ["lore-api-1"], []],
      events,
    });
    const store = createRollbackStore(events, {
      tokens: [
        makeTokenRecord({
          id: "session-step3-1",
          kind: "user",
          login: "alice",
          githubId: 4242,
          releaseKind: "step3",
        }),
        makeTokenRecord({
          id: "session-unmarked-1",
          kind: "user",
          login: "bob",
          githubId: null,
          releaseKind: null,
        }),
        makeTokenRecord({
          id: "pre-upgrade-minted-1",
          kind: "service",
          githubId: null,
          releaseKind: null,
        }),
        makeTokenRecord({
          id: "already-revoked-1",
          kind: "service",
          githubId: 4242,
          releaseKind: "step3",
          revokedAt: EARLIER_REVOKED_AT,
        }),
      ],
      githubTokens: [
        { tokenId: "session-step3-1", encryptedTokens: "sealed-pair-1" },
        { tokenId: "session-other-1", encryptedTokens: "sealed-pair-2" },
      ],
    });
    const minted = await mintApiToken(store.pool, {
      name: "post-upgrade-pat",
      scopes: ["read"],
      createdBy: "alice",
      expiresAt: null,
      kind: "service",
      user: {
        login: "alice",
        displayName: "Alice",
        avatarUrl: "",
        repos: [],
        githubId: 4242,
      },
    });

    await runRollbackCleanup({
      pool: store.pool,
      kubernetesApiUrl,
      kubernetesToken: KUBE_TOKEN,
      namespace: NAMESPACE,
      deploymentName: DEPLOYMENT_NAME,
      waitTimeoutMs: 2000,
      pollIntervalMs: 10,
    });

    expect(summarizeRollbackOutcome(events, store, minted.row.id)).toEqual({
      scaledToZeroBeforePolls: true,
      polledRunningBeforeZero: true,
      dbWritesAfterZeroPods: true,
      step3SessionEnded: true,
      unmarkedSessionEnded: true,
      postUpgradeMintedRevoked: true,
      preUpgradeMintedPreserved: true,
      alreadyRevokedPreserved: true,
      storedGithubTokensRemaining: 0,
    });
  });

  it("fails and leaves all sessions, minted tokens, and stored GitHub tokens untouched when a lore-api pod is still running after its wait", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [["lore-api-still-running"]],
      events,
    });
    const store = createRollbackStore(events, {
      tokens: [
        makeTokenRecord({
          id: "session-keep-1",
          kind: "user",
          login: "alice",
          githubId: 4242,
          releaseKind: "step3",
        }),
        makeTokenRecord({
          id: "minted-keep-1",
          kind: "service",
          githubId: 4242,
          releaseKind: "step3",
        }),
      ],
      githubTokens: [
        { tokenId: "session-keep-1", encryptedTokens: "sealed-keep-1" },
      ],
    });
    const failureMessage = await captureRejection(() =>
      runRollbackCleanup({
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
      sessionRevoked: store.rowById("session-keep-1").revokedAt !== null,
      mintedTokenRevoked: store.rowById("minted-keep-1").revokedAt !== null,
      storedGithubTokensRemaining: store.storedGithubTokenCount(),
    }).toEqual({
      rejectedWithPodReason: true,
      dbWritesCount: 0,
      sessionRevoked: false,
      mintedTokenRevoked: false,
      storedGithubTokensRemaining: 1,
    });
  });

  it("fails and touches no database rows when the Kubernetes pod check fails", async () => {
    const events: string[] = [];
    const kubernetesApiUrl = await startKubeApiServer({
      podSnapshots: [[]],
      podsStatus: 500,
      events,
    });
    const store = createRollbackStore(events, {
      tokens: [
        makeTokenRecord({
          id: "session-keep-2",
          kind: "user",
          login: "alice",
          githubId: 4242,
          releaseKind: "step3",
        }),
        makeTokenRecord({
          id: "minted-keep-2",
          kind: "service",
          githubId: 4242,
          releaseKind: "step3",
        }),
      ],
      githubTokens: [
        { tokenId: "session-keep-2", encryptedTokens: "sealed-keep-2" },
      ],
    });
    const failureMessage = await captureRejection(() =>
      runRollbackCleanup({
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
      sessionRevoked: store.rowById("session-keep-2").revokedAt !== null,
      mintedTokenRevoked: store.rowById("minted-keep-2").revokedAt !== null,
      storedGithubTokensRemaining: store.storedGithubTokenCount(),
    }).toEqual({
      rejected: true,
      dbWritesCount: 0,
      sessionRevoked: false,
      mintedTokenRevoked: false,
      storedGithubTokensRemaining: 1,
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

function summarizeRollbackOutcome(
  events: string[],
  store: ReturnType<typeof createRollbackStore>,
  mintedId: string,
) {
  const scaleIndex = events.indexOf("scale:0");
  const lastPollIndex = events.lastIndexOf("pods:1");
  const zeroPodsIndex = events.indexOf("pods:0");
  const firstDbWriteIndex = events.findIndex((e) => e.startsWith("db:"));
  const earlierRevoked = store.rowById("already-revoked-1").revokedAt;

  return {
    scaledToZeroBeforePolls: scaleIndex >= 0 && scaleIndex < lastPollIndex,
    polledRunningBeforeZero:
      lastPollIndex >= 0 && lastPollIndex < zeroPodsIndex,
    dbWritesAfterZeroPods:
      zeroPodsIndex >= 0 && zeroPodsIndex < firstDbWriteIndex,
    step3SessionEnded: store.rowById("session-step3-1").revokedAt !== null,
    unmarkedSessionEnded:
      store.rowById("session-unmarked-1").revokedAt !== null,
    postUpgradeMintedRevoked: store.rowById(mintedId).revokedAt !== null,
    preUpgradeMintedPreserved:
      store.rowById("pre-upgrade-minted-1").revokedAt === null,
    alreadyRevokedPreserved:
      earlierRevoked?.getTime() === EARLIER_REVOKED_AT.getTime(),
    storedGithubTokensRemaining: store.storedGithubTokenCount(),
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

  return selector.includes("lore-api");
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
  const replicas = await readScaleReplicas(req);

  config.events.push(`scale:${replicas ?? "unknown"}`);
  writeJson(res, 200, {
    kind: "Scale",
    spec: { replicas: replicas ?? 0 },
  });
}

async function readScaleReplicas(
  req: IncomingMessage,
): Promise<number | undefined> {
  const body = (await readJsonBody(req)) as { spec?: { replicas?: number } };

  return body.spec?.replicas;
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
  kind: "user" | "service" | "ci";
  githubId: number | null;
  releaseKind: string | null;
  login?: string | null;
  revokedAt?: Date | null;
}): TokenRecord {
  const tokenHash = createHash("sha256").update(input.id).digest("hex");

  return {
    id: input.id,
    name: input.id,
    tokenHash,
    scopes: ["read", "write", "admin"],
    kind: input.kind,
    login: input.login ?? null,
    githubId: input.githubId,
    releaseKind: input.releaseKind,
    revokedAt: input.revokedAt ?? null,
    startedAt: STARTED_AT,
  };
}

function createRollbackStore(
  events: string[],
  seed: { tokens: TokenRecord[]; githubTokens: StoredGithubTokenRecord[] },
) {
  const state = {
    rows: seed.tokens.map((row) => ({ ...row })),
    githubTokens: seed.githubTokens.map((row) => ({ ...row })),
    writes: 0,
    txSnapshot: null as {
      rows: TokenRecord[];
      githubTokens: StoredGithubTokenRecord[];
    } | null,
  };
  const execute = (sql: string, params: unknown[] = []) =>
    Promise.resolve(routeRollbackSql(state, events, sql, params));
  const client = { query: execute, release: () => undefined };
  const pool = {
    query: execute,
    connect: async () => client,
  } as unknown as Pool;

  return {
    pool,
    dbWriteCount: () => state.writes,
    storedGithubTokenCount: () => state.githubTokens.length,
    rowById: (id: string) => findRowById(state.rows, id),
  };
}

function findRowById(rows: TokenRecord[], id: string): TokenRecord {
  const found = rows.find((row) => row.id === id);

  enforceTrue(found, Error, `missing token row ${id}`);

  return found;
}

function routeRollbackSql(
  state: {
    rows: TokenRecord[];
    githubTokens: StoredGithubTokenRecord[];
    writes: number;
    txSnapshot: {
      rows: TokenRecord[];
      githubTokens: StoredGithubTokenRecord[];
    } | null;
  },
  events: string[],
  sql: string,
  params: unknown[],
) {
  const trimmed = sql.trim();

  if (/^(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(trimmed)) {
    return handleTransactionSql(state, trimmed);
  }

  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return handleInsertToken(state.rows, sql, params);
  }

  if (sql.includes("UPDATE pipeline.api_tokens")) {
    state.writes += 1;
    events.push("db:revoke");

    return applyRevocationUpdate(state.rows, sql, params);
  }

  if (
    !/(?:DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+pipeline\.user_session_tokens/i.test(
      sql,
    )
  ) {
    return { rows: [], rowCount: 0 };
  }
  state.writes += 1;
  events.push("db:delete-github-tokens");
  state.githubTokens.splice(0, state.githubTokens.length);

  return { rows: [], rowCount: 0 };
}

function handleTransactionSql(
  state: {
    rows: TokenRecord[];
    githubTokens: StoredGithubTokenRecord[];
    txSnapshot: {
      rows: TokenRecord[];
      githubTokens: StoredGithubTokenRecord[];
    } | null;
  },
  trimmed: string,
) {
  if (/^BEGIN\b/i.test(trimmed)) {
    state.txSnapshot = {
      rows: state.rows.map((row) => ({ ...row })),
      githubTokens: state.githubTokens.map((row) => ({ ...row })),
    };
  }

  if (/^COMMIT\b/i.test(trimmed)) {
    state.txSnapshot = null;

    return { rows: [], rowCount: 0 };
  }

  if (!/^ROLLBACK\b/i.test(trimmed) || !state.txSnapshot) {
    return { rows: [], rowCount: 0 };
  }
  state.rows.splice(0, state.rows.length, ...state.txSnapshot.rows);
  state.githubTokens.splice(
    0,
    state.githubTokens.length,
    ...state.txSnapshot.githubTokens,
  );
  state.txSnapshot = null;

  return { rows: [], rowCount: 0 };
}

function handleInsertToken(
  rows: TokenRecord[],
  sql: string,
  params: unknown[],
) {
  const match =
    /INSERT\s+INTO\s+pipeline\.api_tokens\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i.exec(
      sql,
    );

  enforceTrue(match, Error, `unrecognized INSERT: ${sql}`);
  const record = parseInsertRecord(match[1], match[2], params);
  const id = `minted-${rows.length + 1}`;
  const scopes = Array.isArray(record.scopes)
    ? (record.scopes as string[])
    : [];
  const name = typeof record.name === "string" ? record.name : id;

  rows.push(buildInsertedToken(id, name, scopes, record));

  return {
    rows: [{ id, name, scopes, created_at: STARTED_AT.toISOString() }],
    rowCount: 1,
  };
}

function parseInsertRecord(
  colList: string,
  valList: string,
  params: unknown[],
): Record<string, unknown> {
  const cols = colList.split(",").map((c) => c.trim());
  const vals = valList.split(",").map((v) => v.trim());
  const record: Record<string, unknown> = {};

  for (let i = 0; i < cols.length; i += 1) {
    record[cols[i]] = resolveInsertValue(vals[i], params);
  }

  return record;
}

function buildInsertedToken(
  id: string,
  name: string,
  scopes: string[],
  record: Record<string, unknown>,
): TokenRecord {
  return {
    id,
    name,
    tokenHash: String(record.token_hash ?? ""),
    scopes,
    kind: (record.kind as TokenRecord["kind"] | undefined) ?? "service",
    login: nullableString(record.login),
    githubId: typeof record.github_id === "number" ? record.github_id : null,
    releaseKind: nullableString(record.release_kind),
    revokedAt: null,
    startedAt: STARTED_AT,
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function resolveInsertValue(expr: string, params: unknown[]): unknown {
  const paramMatch = /^\$(\d+)$/.exec(expr);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  const literalMatch = /^'([^']*)'$/.exec(expr);

  if (literalMatch) {
    return literalMatch[1];
  }

  return /^NULL$/i.test(expr) ? null : expr;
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

  return evaluateCondition(
    row,
    where.replace(/\brevoked_at\s+IS\s+NULL\b/gi, "TRUE"),
    params,
  );
}

function evaluateCondition(
  row: TokenRecord,
  expr: string,
  params: unknown[],
): boolean {
  const orBranches = splitTopLevel(expr, "OR");

  if (orBranches.length > 1) {
    return orBranches.some((branch) => evaluateCondition(row, branch, params));
  }
  const andBranches = splitTopLevel(expr, "AND");

  if (andBranches.length > 1) {
    return andBranches.every((branch) =>
      evaluateCondition(row, branch, params),
    );
  }
  const trimmed = unwrapParens(expr.trim());

  if (trimmed === "" || /^TRUE$/i.test(trimmed)) {
    return true;
  }

  return evaluateLeafPredicate(row, trimmed, params);
}

function evaluateLeafPredicate(
  row: TokenRecord,
  predicate: string,
  params: unknown[],
): boolean {
  const unwrapped = unwrapParens(predicate);

  if (unwrapped !== predicate) {
    return evaluateCondition(row, unwrapped, params);
  }

  if (/\bkind\b/i.test(predicate)) {
    return matchesKindPredicate(row.kind, predicate, params);
  }

  if (/\brelease_kind\b/i.test(predicate)) {
    return matchesReleaseKindPredicate(row.releaseKind, predicate, params);
  }

  return true;
}

function matchesKindPredicate(
  kind: TokenRecord["kind"],
  predicate: string,
  params: unknown[],
): boolean {
  const eqMatch = /\bkind\s*=\s*'([^']+)'/i.exec(predicate);

  if (eqMatch) {
    return kind === eqMatch[1];
  }
  const paramMatch = /\bkind\s*=\s*\$(\d+)/i.exec(predicate);

  if (paramMatch) {
    return kind === params[Number(paramMatch[1]) - 1];
  }

  return matchesKindList(kind, predicate, params);
}

function matchesKindList(
  kind: TokenRecord["kind"],
  predicate: string,
  params: unknown[],
): boolean {
  const inMatch = /\bkind\s+IN\s*\(([^)]+)\)/i.exec(predicate);

  if (inMatch) {
    const allowed = [...inMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    return allowed.includes(kind);
  }
  const anyMatch = /\bkind\s*=\s*ANY\s*\(\s*\$(\d+)/i.exec(predicate);

  if (anyMatch) {
    const list = params[Number(anyMatch[1]) - 1];

    return Array.isArray(list) && list.includes(kind);
  }

  return true;
}

function matchesReleaseKindPredicate(
  releaseKind: string | null,
  predicate: string,
  params: unknown[],
): boolean {
  if (/\brelease_kind\s+IS\s+NOT\s+NULL\b/i.test(predicate)) {
    return releaseKind !== null;
  }
  const eqMatch = /\brelease_kind\s*=\s*'([^']+)'/i.exec(predicate);

  if (eqMatch) {
    return releaseKind === eqMatch[1];
  }
  const paramMatch = /\brelease_kind\s*=\s*\$(\d+)/i.exec(predicate);

  if (paramMatch) {
    return releaseKind === params[Number(paramMatch[1]) - 1];
  }

  return true;
}

function splitTopLevel(expr: string, keyword: "AND" | "OR"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const regex = new RegExp(`\\b${keyword}\\b`, "gi");

  for (let i = 0; i < expr.length; i += 1) {
    depth += parenDelta(expr[i]);
    const hit = depth === 0 ? matchAt(regex, expr, i) : false;

    if (hit) {
      parts.push(expr.slice(start, i));
      i += keyword.length - 1;
      start = i + 1;
    }
  }
  parts.push(expr.slice(start));

  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function matchAt(regex: RegExp, expr: string, index: number): boolean {
  regex.lastIndex = index;
  const match = regex.exec(expr);

  return match !== null && match.index === index;
}

function parenDelta(ch: string): number {
  if (ch === "(") {
    return 1;
  }

  return ch === ")" ? -1 : 0;
}

function unwrapParens(expr: string): string {
  const trimmed = expr.trim();

  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) {
    return trimmed;
  }
  let depth = 0;

  for (let i = 0; i < trimmed.length - 1; i += 1) {
    depth += parenDelta(trimmed[i]);

    if (depth === 0) {
      return trimmed;
    }
  }

  return trimmed.slice(1, -1).trim();
}
