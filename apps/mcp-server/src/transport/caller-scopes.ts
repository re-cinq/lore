import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const callerScopes = new AsyncLocalStorage<string[]>();

/** The scopes a gateway token grants, carried for everything `work` awaits. Static-token and stdio callers never bind any, so they are not scope-checked here. */
export function withCallerScopes<T>(scopes: string[], work: () => T): T {
  return callerScopes.run(scopes, work);
}

// A tool is listed only when lore-api lets a visit token reach every route it calls (visit-gateway-token FR-056). Left out, so hidden from and refused to a visit token: lore_list_repos, lore_get_analytics, lore_my_usage, lore_agent_stats and lore_versions (organisation-wide answers), lore_onboard_repo (an admin's act), lore_retry_station (its route asks for the task scope, which no visit token holds) lore_ingest_files (a repository's CI ingests what merges; no visit does), and a person's plan tools, lore_plan_list, lore_plan_create and the steps of the planning flow (a person starts a plan and takes it through the flow; an agent's visit works on the one plan of its run).
const TOOL_SCOPES: Partial<Record<string, string>> = {
  lore_search_context: "context:read",
  lore_assemble_context: "context:read",
  lore_query_graph: "context:read",
  lore_read_memory: "context:read",
  lore_list_memories: "context:read",
  lore_search_memory: "context:read",
  lore_get_run: "context:read",
  lore_write_memory: "context:write",
  lore_write_episode: "context:write",
  lore_delete_memory: "context:write",
  "lore-query-trace": "context:read",
  lore_explain_code: "context:read",
  lore_get_ci_failures: "context:read",
  lore_get_ci_job_log: "context:read",
  lore_get_pr_status: "context:read",
  lore_get_run_assets: "context:read",
  lore_get_run_blob: "context:read",
  lore_get_run_node_logs: "context:read",
  lore_get_run_transcript: "context:read",
  lore_list_runs: "context:read",
  lore_next_ready_issue: "context:read",
  lore_plan_read: "context:read",
  lore_search_tickets: "context:read",
  lore_plan_edit: "context:write",
};

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

/** Wraps the server's tools/call handler so a gateway token lacking the tool's scope is refused before the handler or lore-api runs (FR-194). */
export function enforceToolScope(server: McpServer): void {
  const handlers = (
    server.server as unknown as { _requestHandlers: Map<string, Handler> }
  )._requestHandlers;
  const inner = handlers.get("tools/call");
  const lister = handlers.get("tools/list");

  if (lister) {
    handlers.set("tools/list", scopedToolList(lister));
  }

  if (!inner) {
    return;
  }
  handlers.set("tools/call", scopedToolCall(inner));
}

/** Omits from tools/list every tool a scoped gateway token could not call, so a read-only run is offered no write tool (FR-095). */
function scopedToolList(inner: Handler): Handler {
  return async (request, extra) => {
    const result = await inner(request, extra);
    const granted = callerScopes.getStore();

    if (!granted) {
      return result;
    }
    const { tools } = result as { tools: Array<{ name: string }> };

    return {
      ...(result as object),
      tools: tools.filter((tool) => {
        const required = TOOL_SCOPES[tool.name];

        return required !== undefined && granted.includes(required);
      }),
    };
  };
}

function scopedToolCall(inner: Handler): Handler {
  return async (request, extra) => {
    const granted = callerScopes.getStore();

    if (!granted) {
      return inner(request, extra);
    }
    const refusal = scopeRefusal(toolNameOf(request), granted);

    return refusal ?? inner(request, extra);
  };
}

function toolNameOf(request: unknown): string | undefined {
  const { params } = request as { params?: { name?: string } };

  return params?.name;
}

function scopeRefusal(
  name: string | undefined,
  granted: string[],
):
  | { isError: true; content: Array<{ type: "text"; text: string }> }
  | undefined {
  const required = name ? TOOL_SCOPES[name] : undefined;

  if (required && granted.includes(required)) {
    return undefined;
  }

  return {
    isError: true,
    content: [{ type: "text", text: refusalMessage(name, required) }],
  };
}

function refusalMessage(
  name: string | undefined,
  required: string | undefined,
): string {
  return required
    ? `Refused: the visit token lacks the ${required} scope that ${name} needs.`
    : `Refused: ${name} declares no scope a visit token can hold.`;
}
