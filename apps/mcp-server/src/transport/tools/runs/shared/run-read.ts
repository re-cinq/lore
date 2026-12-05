import { apiSegment } from "../../shared/api-segment.js";
import { errorMessage } from "@re-cinq/lore-shared/error-classify.js";
import {
  textResult,
  withReadCache,
  type ProxyResult,
} from "../../shared/deps.js";
import { fetchApiJson, proxiedJsonText } from "../../shared/api-json.js";
import {
  resolveApiCredentials,
  type ToolText,
} from "../../pipeline/shared/pipeline-api.js";

export const RUNS_NEED_API = "Assembly-line runs require LORE_API_URL.";

export type ApiGet = (path: string) => Promise<ProxyResult>;

export type ApiPost = (path: string, body: unknown) => Promise<ProxyResult>;

export interface RunRead {
  tool: string;
  op: string;
  load: (get: ApiGet, post: ApiPost) => Promise<ProxyResult>;
  /** Only for content that never changes once written, such as a blob. */
  cache?: { args: Record<string, unknown>; ttlSeconds: number };
}

export async function readRun(read: RunRead): Promise<ToolText> {
  const creds = await resolveApiCredentials();

  if (!creds) {
    return textResult(RUNS_NEED_API);
  }
  const get: ApiGet = (path) =>
    fetchApiJson(`${creds.apiUrl}${path}`, creds.token);
  const post: ApiPost = (path, body) =>
    fetchApiJson(`${creds.apiUrl}${path}`, creds.token, body);

  try {
    const proxied = await withReadCache(
      read.cache && { tool: read.tool, ...read.cache },
      () => read.load(get, post),
      { label: false },
    );

    return proxiedJsonText(read.tool, proxied);
  } catch (err) {
    return textResult(`Error ${read.op}: ${errorMessage(err)}`);
  }
}

export function runPath(runId: string, suffix = ""): string {
  return `/api/assembly-runs/${apiSegment(runId)}${suffix}`;
}

export function queryString(
  params: Record<string, string | number | undefined>,
): string {
  const present = Object.entries(params).filter(
    ([, value]) => value !== undefined,
  );

  return present.length
    ? `?${new URLSearchParams(present.map(([key, value]) => [key, String(value)]))}`
    : "";
}

export function partError(result: Extract<ProxyResult, { ok: false }>): {
  error: string;
} {
  return {
    error: result.reason === "not_configured" ? result.reason : result.detail,
  };
}

export interface PartPaths {
  required: Record<string, string>;
  optional?: Record<string, string>;
}

// A failed optional part becomes {error}: a run Lore's own engine walked has no DoD or bag on the floor.
export async function readParts(
  get: ApiGet,
  parts: PartPaths,
): Promise<ProxyResult> {
  // Required parts first: a refusal there (e.g. an ended visit) must not fan out into more calls.
  const required = await fetchEntries(get, parts.required);
  const requiredFailure = required.find(([, result]) => !result.ok);

  if (requiredFailure) {
    return requiredFailure[1];
  }
  const optional = await fetchEntries(get, parts.optional ?? {});

  return mergedPartsResult([...required, ...optional]);
}

async function fetchEntries(
  get: ApiGet,
  paths: Record<string, string>,
): Promise<Array<[string, ProxyResult]>> {
  return Promise.all(
    Object.entries(paths).map(
      async ([key, path]): Promise<[string, ProxyResult]> => [
        key,
        await get(path),
      ],
    ),
  );
}

function mergedPartsResult(entries: Array<[string, ProxyResult]>): ProxyResult {
  const merged = entries.map(([key, result]) => [key, partValue(result)]);

  return { ok: true, body: JSON.stringify(Object.fromEntries(merged)) };
}

function partValue(result: ProxyResult): unknown {
  return result.ok ? JSON.parse(result.body) : partError(result);
}
