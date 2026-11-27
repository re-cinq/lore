import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const callerScopes = new AsyncLocalStorage<string[]>();

/** The scopes a gateway token grants, carried for everything `work` awaits. Static-token and stdio callers never bind any, so they are not scope-checked here. */
export function withCallerScopes<T>(scopes: string[], work: () => T): T {
  return callerScopes.run(scopes, work);
}

const TOOL_SCOPES: Record<string, string> = {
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
  lore_ingest_files: "context:write",
};

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

/** Wraps the server's tools/call handler so a gateway token lacking the tool's scope is refused before the handler or lore-api runs (FR-194). */
export function enforceToolScope(server: McpServer): void {
  const handlers = (
    server.server as unknown as { _requestHandlers: Map<string, Handler> }
  )._requestHandlers;
  const inner = handlers.get("tools/call");

  if (!inner) {
    return;
  }
  handlers.set("tools/call", scopedToolCall(inner));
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
