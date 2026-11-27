/** API proxy client for local mode; tools proxy reads/writes to remote Lore API. */
import { currentCallerBearer } from "@re-cinq/lore-shared/http/caller-bearer.js";
import {
  isCacheEnabled,
  readFresh,
  readAny,
  store,
  markFresh,
  markStale,
  type ReadCachePolicy,
} from "./proxy-cache.js";
import {
  ASSEMBLY_PROXY_LIMITS,
  DEFAULT_PROXY_LIMITS,
  PROXY_RETRY_DELAYS_MS,
  requestWithRetry,
  type ProxyLimits,
} from "./proxy-retry.js";

// ProxyResult distinguishes not_configured/unreachable; denied (401/403) prevents stale-cache serve.
export type ProxyResult =
  | { ok: true; body: string }
  | { ok: false; reason: "not_configured" }
  | {
      ok: false;
      reason: "unreachable";
      detail: string;
      /** Set only for non-retriable HTTP to distinguish authoritative refusal from outage. */
      status?: number;
      /** That response's raw body, when it had one. */
      body?: string;
    }
  | { ok: false; reason: "denied"; detail: string };

export { PROXY_RETRY_DELAYS_MS, ASSEMBLY_PROXY_LIMITS };

export async function proxyToApi(
  endpoint: string,
  body: Record<string, unknown>,
  limits: ProxyLimits = DEFAULT_PROXY_LIMITS,
): Promise<ProxyResult> {
  return withApiTarget(({ apiUrl, apiToken }) =>
    requestWithRetry(
      () => postJson(`${apiUrl}${endpoint}`, apiToken, body, limits.timeoutMs),
      `proxy ${endpoint}`,
      refusalResult,
      limits,
    ),
  );
}

export type ApiTokenSource = () =>
  Promise<string | undefined> | string | undefined;

let tokenSource: ApiTokenSource | null = null;

/** Replaces `LORE_INGEST_TOKEN` as this process's API credential (null restores the environment). A caller's own bearer still wins. */
export function setApiTokenSource(source: ApiTokenSource | null): void {
  tokenSource = source;
}

/** The bearer this process sends to the API: the caller's, else the token source's, else `LORE_INGEST_TOKEN` when no source is set. */
export async function resolveApiToken(): Promise<string | undefined> {
  const caller = currentCallerBearer();

  if (caller) {
    return caller;
  }

  return tokenSource ? await tokenSource() : process.env.LORE_INGEST_TOKEN;
}

/** Runs a call against the configured API, or answers not_configured when this process was never pointed at one. */
async function withApiTarget(
  call: (target: { apiUrl: string; apiToken: string }) => Promise<ProxyResult>,
): Promise<ProxyResult> {
  const apiUrl = process.env.LORE_API_URL;
  const apiToken = apiUrl ? await resolveApiToken() : undefined;

  return apiUrl && apiToken
    ? call({ apiUrl, apiToken })
    : { ok: false, reason: "not_configured" };
}

// One POST to the API, bearing the ingest token. Rebuilt per attempt rather than captured: a Request body cannot be replayed, so the retry loop needs a fresh one each time.
function postJson(
  url: string,
  apiToken: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: postHeaders(apiToken),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// The ingest token on a JSON POST.
function postHeaders(apiToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiToken}`,
    "Content-Type": "application/json",
  };
}

// A non-retriable 4xx. Carries the server's own message, status and body through, so the caller can tell a refusal from an unreachable API rather than seeing both as "it did not work".
function refusalResult(
  status: number,
  detail: string,
  errorBody: string,
): ProxyResult {
  return { ok: false, reason: "unreachable", detail, status, body: errorBody };
}

export function proxyMemory(
  action: string,
  params: Record<string, unknown>,
  limits?: ProxyLimits,
): Promise<ProxyResult> {
  return proxyToApi("/api/memory", { action, ...params }, limits);
}

type ReadCacheOpts = { label?: boolean; cacheIf?: (body: string) => boolean };

interface StaleFallbackInput {
  policy: ReadCachePolicy;
  result: Extract<ProxyResult, { ok: false }>;
  label: boolean;
}

// Cache wrapper for proxied reads; fresh hit short-circuits network; stale on unreachable.
export async function withReadCache(
  policy: ReadCachePolicy | undefined,
  doProxy: () => Promise<ProxyResult>,
  opts?: ReadCacheOpts,
): Promise<ProxyResult> {
  if (!policy || !isCacheEnabled()) {
    return doProxy();
  }
  const { label, cacheIf } = resolveReadCacheOpts(opts);
  const hit = readFreshHit({ policy, label });

  if (hit) {
    return hit;
  }

  const result = await doProxy();

  if (result.ok) {
    storeSafely(policy, result.body, cacheIf);

    return result;
  }

  return serveStaleFallback({ policy, result, label });
}

function resolveReadCacheOpts(
  opts: ReadCacheOpts | undefined,
): Required<Pick<ReadCacheOpts, "label">> & Pick<ReadCacheOpts, "cacheIf"> {
  return { label: opts?.label !== false, cacheIf: opts?.cacheIf };
}

function readFreshHit({
  policy,
  label,
}: {
  policy: ReadCachePolicy;
  label: boolean;
}): ProxyResult | null {
  const fresh = readFresh(policy);

  return fresh ? serveFresh({ fresh, label }) : null;
}

function serveFresh({
  fresh,
  label,
}: {
  fresh: { body: string; ageSeconds: number };
  label: boolean;
}): ProxyResult {
  return {
    ok: true,
    body: label ? markFresh(fresh.body, fresh.ageSeconds) : fresh.body,
  };
}

function storeSafely(
  policy: ReadCachePolicy,
  body: string,
  cacheIf?: (body: string) => boolean,
): void {
  try {
    storeWhenCacheable(policy, body, cacheIf);
  } catch {
    // cache fault — derived data, never authority
  }
}

function storeWhenCacheable(
  policy: ReadCachePolicy,
  body: string,
  cacheIf?: (body: string) => boolean,
): void {
  if (cacheIf && !cacheIf(body)) {
    return;
  }
  store(policy, body);
}

function serveStaleFallback({
  policy,
  result,
  label,
}: StaleFallbackInput): ProxyResult {
  if (result.reason !== "unreachable" || result.status !== undefined) {
    return result;
  }
  const stale = readAny(policy);

  if (!stale) {
    return result;
  }

  return {
    ok: true,
    body: label ? markStale(stale.body, stale.ageSeconds) : stale.body,
  };
}

// GET sibling of proxyToApi for read-only routes; same gate/budget/shape, no body.
export function proxyGetApi(
  path: string,
  limits: ProxyLimits = DEFAULT_PROXY_LIMITS,
): Promise<ProxyResult> {
  return withApiTarget(({ apiUrl, apiToken }) =>
    requestWithRetry(
      () =>
        fetch(`${apiUrl}${path}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${apiToken}` },
          signal: AbortSignal.timeout(limits.timeoutMs),
        }),
      `proxy GET ${path}`,
      refusalResult,
      limits,
    ),
  );
}

// Format MCP error for unreachable proxy; surfaces failure instead of silent fallback.
export function unreachableError(
  op: string,
  detail: string,
): { content: [{ type: "text"; text: string }] } {
  return {
    content: [
      {
        type: "text" as const,
        text:
          `Lore API unreachable for ${op} after ${PROXY_RETRY_DELAYS_MS.length + 1} attempts: ${detail}. ` +
          `Refusing local-file fallback to prevent silent divergence from the org-wide DB. ` +
          `Check the GKE service (lore-api pods) and retry.`,
      },
    ],
  };
}

export function failedProxyError(
  op: string,
  failure: Extract<ProxyResult, { reason: "unreachable" }>,
): { content: [{ type: "text"; text: string }] } {
  if (!failure.status) {
    return unreachableError(op, failure.detail);
  }

  return {
    content: [
      {
        type: "text" as const,
        text: `Lore API rejected ${op}: ${failure.detail}`,
      },
    ],
  };
}

// Format MCP error for proxy access denial (401/403); surfaces refusal instead of stale/local fallback.
export function deniedError(
  op: string,
  detail: string,
): { content: [{ type: "text"; text: string }] } {
  return {
    content: [
      {
        type: "text" as const,
        text:
          `Lore API denied access for ${op}: ${detail}. ` +
          `Your token may be revoked, expired, or lack the required scope. ` +
          `Not serving a cached copy for a denied request. Re-authenticate and retry.`,
      },
    ],
  };
}

/** The MCP content envelope every tool answers in. One place to build it, so a tool returns text rather than assembling a protocol shape. A JSON array is wrapped as `{results}`: gemini-cli lifts a JSON text into `structuredContent`, which the MCP schema only accepts as an object, so an array answer failed every Gemini pod's call. */
export function textResult(text: string): {
  content: [{ type: "text"; text: string }];
} {
  return { content: [{ type: "text" as const, text: objectText(text) }] };
}

function objectText(text: string): string {
  if (!text.trimStart().startsWith("[")) {
    return text;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    return Array.isArray(parsed) ? JSON.stringify({ results: parsed }) : text;
  } catch {
    return text;
  }
}

// Format MCP error for unconfigured API endpoint/token; distinct from unreachable.
export function unconfiguredError(op: string): {
  content: [{ type: "text"; text: string }];
} {
  return {
    content: [
      {
        type: "text" as const,
        text:
          `Lore API not configured for ${op}: set LORE_API_URL + LORE_INGEST_TOKEN. ` +
          `Run install.sh or export them manually, then retry.`,
      },
    ],
  };
}
