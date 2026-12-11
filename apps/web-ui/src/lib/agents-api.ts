import type { components } from "./api/schema";
import type { AgentDefinition } from "./agents-mirror";
import { resolveLoreApiConfig } from "./lore-api-config";

// Server-to-server client for the mcp-server agents API — image changes need the CODEOWNERS approval-PR header; the person's session token (an admin session for these routes) never reaches the browser.
export const DEFAULT_EXECUTION_IMAGE =
  "ghcr.io/re-cinq/lore-claude-runner:latest";

export type AgentSaveResult =
  | { status: "ok"; agent: AgentDefinition }
  | { status: "two_key_required"; detail: string }
  | { status: "codeowners_failed"; code: string; detail: string }
  | { status: "unconfigured" }
  | { status: "error"; message: string };

export async function listAgents(repo: string): Promise<AgentDefinition[]> {
  return await fetchAgentList(`/api/repos/${repo}/agent-definitions`);
}

/** The org-default catalog — org rows overlaid on the yaml fallback, no per-repo layer. Feeds the global /agents page. */
export async function listOrgAgents(): Promise<AgentDefinition[]> {
  return await fetchAgentList("/api/agent-definitions");
}

export interface AgentUsageRef {
  blueprint: string;
  node_id: string;
  inherited: boolean;
}

/** Where each catalog entry is dispatched from, keyed by name; null (not `{}`) when the endpoint is unreachable, so "unknown" never renders as "nothing references anything". */
export interface AgentUsage {
  refs: Record<string, AgentUsageRef[]>;
}

/** The usage endpoint's wire shape, before it is keyed by name. */
interface AgentUsageBody {
  usage?: Array<{ name: string; used_by: AgentUsageRef[] }>;
}

export async function fetchAgentUsage(): Promise<AgentUsage | null> {
  const body = await getCatalogJson<AgentUsageBody>(
    "/api/agent-definitions/usage",
  );

  return body ? buildAgentUsage(body) : null;
}

export type RepoPack = components["schemas"]["RepoPack"];

export async function fetchRepoPack(repo: string): Promise<RepoPack | null> {
  return getCatalogJson<RepoPack>(`/api/repos/${repo}/pack`);
}

/** One definition's floor work over the activity window. */
export type DefinitionActivity =
  components["schemas"]["AgentDefinitionActivity"]["activity"][number];

/** Each definition's last 30 days on the floor, org-wide or on one repository's runs, keyed by name; null when the endpoint is unreachable, so unknown never reads as "no runs". */
export async function fetchDefinitionActivity(
  repo?: string,
): Promise<Record<string, DefinitionActivity> | null> {
  const body = await getCatalogJson<
    components["schemas"]["AgentDefinitionActivity"]
  >(
    repo
      ? `/api/agent-definitions/activity?repo=${encodeURIComponent(repo)}`
      : "/api/agent-definitions/activity",
    ACTIVITY_TIMEOUT_MS,
  );

  return body
    ? Object.fromEntries(body.activity.map((entry) => [entry.name, entry]))
    : null;
}

/** Whether every cluster holds an agent definition's latest version, by its name. */
export type AgentPresence =
  components["schemas"]["AgentDefinitionPresence"]["presence"][string];

/** Each definition's presence on the clusters, keyed by name; null when the endpoint is unreachable, so unknown never reads as "on no cluster". */
export async function fetchAgentPresence(): Promise<Record<
  string,
  AgentPresence
> | null> {
  const body = await getCatalogJson<
    components["schemas"]["AgentDefinitionPresence"]
  >("/api/agent-definitions/presence");

  return body ? body.presence : null;
}

/** The models the live clusters' catalogs list; null when the endpoint is unreachable, so unknown never reads as "listed nowhere". */
export type ListedModels = components["schemas"]["AgentDefinitionModels"];

export function fetchListedModels(): Promise<ListedModels | null> {
  return getCatalogJson<ListedModels>("/api/agent-definitions/models");
}

/** How long the activity read may hold up a page: the floor's costs are a fact beside the definitions, not worth the full catalog wait. */
const ACTIVITY_TIMEOUT_MS = 5_000;

/** A catalog GET that answers null for an unreachable or unhappy endpoint rather than throwing into the render. */
async function getCatalogJson<T>(
  path: string,
  timeoutMs = 15_000,
): Promise<T | null> {
  const c = await resolveLoreApiConfig();

  if (!c) {
    return null;
  }

  try {
    const res = await fetch(`${c.apiUrl}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${c.token}` },
      cache: "no-store",
    });

    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** POSTs to the collection, so a name that already has a repo row is rejected by the API rather than silently overwritten. */
export function createAgent(
  repo: string,
  def: Partial<AgentDefinition> & { name: string },
  approvalPr?: string,
): Promise<AgentSaveResult> {
  return writeAgent(repo, def, { name: undefined, method: "POST" }, approvalPr);
}

/** PUTs to the named resource, which upserts the repo's PROJECT row — an org definition forks into a repo-owned one on its first edit. */
export function updateAgent(
  repo: string,
  def: Partial<AgentDefinition> & { name: string },
  approvalPr?: string,
): Promise<AgentSaveResult> {
  return writeAgent(repo, def, { name: def.name, method: "PUT" }, approvalPr);
}

/** Global /agents editor's write — API refuses a non-empty image here (repo-scoped two-key ceremony), surfacing as a plain error. */
export async function saveOrgAgent(
  def: Partial<AgentDefinition> & { name: string },
): Promise<AgentSaveResult> {
  const c = await resolveLoreApiConfig();

  if (!c) {
    return { status: "unconfigured" };
  }

  return writeDefinition({
    url: `${c.apiUrl}/api/agent-definitions/${encodeURIComponent(def.name)}`,
    method: "PUT",
    headers: writeHeaders(c.token),
    body: JSON.stringify(def),
  });
}

export async function deleteAgent(
  repo: string,
  name: string,
): Promise<AgentSaveResult> {
  const c = await resolveLoreApiConfig();

  if (!c) {
    return { status: "unconfigured" };
  }

  return deleteDefinition(agentUrl(c.apiUrl, repo, name), c.token, name);
}

/** A catalog read: an unreachable or unhappy endpoint reads as an empty catalog, never as a thrown render. */
async function fetchAgentList(path: string): Promise<AgentDefinition[]> {
  const c = await resolveLoreApiConfig();

  if (!c) {
    return [];
  }

  try {
    const res = await fetch(`${c.apiUrl}${path}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${c.token}` },
      cache: "no-store",
    });

    if (!res.ok) {
      return [];
    }
    const body = (await res.json()) as { agents?: AgentDefinition[] };

    return body.agents ?? [];
  } catch {
    return [];
  }
}

function buildAgentUsage(body: AgentUsageBody): AgentUsage {
  return {
    refs: Object.fromEntries(
      (body.usage ?? []).map((entry) => [entry.name, entry.used_by]),
    ),
  };
}

async function writeAgent(
  repo: string,
  def: Partial<AgentDefinition> & { name: string },
  target: { name: string | undefined; method: "POST" | "PUT" },
  approvalPr?: string,
): Promise<AgentSaveResult> {
  const c = await resolveLoreApiConfig();

  if (!c) {
    return { status: "unconfigured" };
  }

  return writeDefinition({
    url: agentUrl(c.apiUrl, repo, target.name),
    method: target.method,
    headers: writeHeaders(c.token, approvalPr),
    body: JSON.stringify(def),
  });
}

async function deleteDefinition(
  url: string,
  token: string,
  name: string,
): Promise<AgentSaveResult> {
  let res: Response;

  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    });
  } catch (err) {
    return { status: "error", message: (err as Error).message };
  }

  return res.ok ? deletedResult(name) : await readErrorBody(res);
}

interface WriteRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** One definition write; a transport failure becomes a result rather than a throw. */
async function writeDefinition(req: WriteRequest): Promise<AgentSaveResult> {
  let res: Response;

  try {
    res = await fetch(req.url, {
      signal: AbortSignal.timeout(15_000),
      method: req.method,
      headers: req.headers,
      body: req.body,
      cache: "no-store",
    });
  } catch (err) {
    return { status: "error", message: (err as Error).message };
  }

  return mapWriteResponse(res);
}

/** The repo-scoped collection, or one definition inside it when named. */
function agentUrl(apiUrl: string, repo: string, name?: string): string {
  const base = `${apiUrl}/api/repos/${repo}/agent-definitions`;

  return name ? `${base}/${encodeURIComponent(name)}` : base;
}

/** Headers for a definition write. The approval-PR header rides along only when there is one — the two-key gate on privileged fields reads it, and sending an empty value would be a claim of approval nobody made. */
function writeHeaders(
  token: string,
  approvalPr?: string,
): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
    ...(approvalPr ? { "x-lore-approval-pr": approvalPr } : {}),
  };
}

/** The failure the API reported, falling back to the status code. The body is parsed defensively because an error response is exactly the case where it may not be JSON at all — a gateway timeout answers in HTML. */
async function readErrorBody(res: Response): Promise<AgentSaveResult> {
  const body = await res.json().catch(() => ({}) as Record<string, unknown>);

  return {
    status: "error",
    message: String(body.error ?? `HTTP ${res.status}`),
  };
}

/** A delete answers with no body, so the name is all the caller gets back. */
function deletedResult(name: string): AgentSaveResult {
  return { status: "ok", agent: { name } as AgentDefinition };
}

async function mapWriteResponse(res: Response): Promise<AgentSaveResult> {
  const body = await res.json().catch(() => ({}) as Record<string, unknown>);

  if (res.ok) {
    return { status: "ok", agent: body.agent as AgentDefinition };
  }

  return mapErrorBody(res.status, body);
}

function mapErrorBody(
  status: number,
  body: Record<string, unknown>,
): AgentSaveResult {
  if (status !== 403) {
    return genericSaveError(status, body);
  }

  if (body.error === "two_key_required") {
    return { status: "two_key_required", detail: stringField(body.detail) };
  }

  if (body.error === "codeowners_check_failed") {
    return {
      status: "codeowners_failed",
      code: stringField(body.code, "unknown"),
      detail: stringField(body.detail),
    };
  }

  return genericSaveError(status, body);
}

function genericSaveError(
  status: number,
  body: Record<string, unknown>,
): AgentSaveResult {
  return {
    status: "error",
    message: `${String(body.error ?? `HTTP ${status}`)}${firstIssue(body.issues)}`,
  };
}

function stringField(value: unknown, fallback = ""): string {
  return String(value ?? fallback);
}

/** The first validation issue of a refused write, as `: path: message`, so the form says which field was wrong. */
function firstIssue(issues: unknown): string {
  const listed = Array.isArray(issues)
    ? (issues as { path?: unknown[]; message?: string }[])
    : [];
  const issue = listed.at(0);

  return issue?.message
    ? `: ${(issue.path ?? []).join(".")}: ${issue.message}`
    : "";
}
