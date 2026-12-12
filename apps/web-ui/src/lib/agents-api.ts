import type { components } from "./api/schema";
import type { AgentDefinition } from "./agents-mirror";
import { resolveLoreApiConfig } from "./lore-api-config";

// Server-to-server reads of the agents API; the person's session token never reaches the browser.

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
