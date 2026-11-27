import {
  deniedError,
  textResult,
  unreachableError,
  type ProxyResult,
} from "./deps.js";
import {
  type ToolText,
  isAuthDenied,
} from "../pipeline/shared/pipeline-api.js";

/** One authenticated call, classified into ok/denied/unreachable; with a body it is a POST. */
export async function fetchApiJson(
  url: string,
  apiToken: string,
  body?: unknown,
): Promise<ProxyResult> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    ...requestInit(apiToken, body),
  });

  if (res.ok) {
    return { ok: true, body: JSON.stringify(await res.json()) };
  }

  return body === undefined ? readFailureWithReason(res) : writeFailure(res);
}

function requestInit(apiToken: string, body: unknown): RequestInit {
  const authorization = { Authorization: `Bearer ${apiToken}` };

  if (body === undefined) {
    return { headers: authorization };
  }

  return {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

// A GET refusal (401/403) carries the API's reason; any other status is an outage.
async function readFailureWithReason(res: Response): Promise<ProxyResult> {
  return isAuthDenied(res.status) ? deniedWithReason(res) : readFailure(res);
}

async function writeFailure(res: Response): Promise<ProxyResult> {
  if (isAuthDenied(res.status)) {
    return deniedWithReason(res);
  }

  if (res.status >= 500) {
    return readFailure(res);
  }
  const detail = `HTTP ${res.status} ${res.statusText}: ${await refusalReason(res)}`;

  return { ok: false, reason: "unreachable", detail, status: res.status };
}

// A 401/403 carries the API's refusal reason (e.g. visit_ended) in its body; the caller must see it.
async function deniedWithReason(res: Response): Promise<ProxyResult> {
  const detail = `HTTP ${res.status} ${res.statusText}`;
  const answer = (await readJsonBody(res)) as {
    error?: unknown;
  } | null;

  return {
    ok: false,
    reason: "denied",
    detail:
      typeof answer?.error === "string" ? `${detail}: ${answer.error}` : detail,
  };
}

function readFailure(res: Response): ProxyResult {
  const detail = `HTTP ${res.status} ${res.statusText}`;

  if (isAuthDenied(res.status)) {
    return { ok: false, reason: "denied", detail };
  }

  return { ok: false, reason: "unreachable", detail };
}

// A POST the API refuses (400, 404, 409) carries its reason in the body; a GET's caller only needs the status.
async function refusalReason(res: Response): Promise<string> {
  const answer = (await readJsonBody(res)) as {
    message?: string;
  } | null;

  return answer?.message ?? "no reason given";
}

// A body that is absent, unreadable or not JSON reads as null; a refusal must still reach the caller.
async function readJsonBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** fetchApiJson never yields not_configured: callers return early on missing credentials, so it reads as unreachable here. */
export function proxiedJsonText(
  toolName: string,
  proxied: ProxyResult,
): ToolText {
  if (proxied.ok) {
    return textResult(proxied.body);
  }

  if (proxied.reason === "denied") {
    return deniedError(toolName, proxied.detail);
  }

  if (proxied.reason === "unreachable" && proxied.status) {
    return textResult(`The Lore API refused ${toolName}: ${proxied.detail}`);
  }

  return unreachableError(
    toolName,
    proxied.reason === "unreachable" ? proxied.detail : "not configured",
  );
}
