import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const personCaller = new AsyncLocalStorage<"person">();

/** Runs `work` for a signed-in person the gateway admitted by token exchange: in any mode, that caller is offered and served the people tools only, as lore-api holds their token to the matching routes. */
export function asPersonCaller<T>(work: () => T): T {
  return personCaller.run("person", work);
}

/** What a gateway offers a signed-in person (specs/mcp-gateway-sign-in FR-055): the plan tools, and reading to follow a plan's run to its pull request. Every other tool of the agent set is hidden from the list and refused when called; lore-api holds the person's token to the matching routes (FR-056). */
const PEOPLE_TOOLS: ReadonlySet<string> = new Set([
  "lore_plan_list",
  "lore_plan_create",
  "lore_plan_read",
  "lore_plan_edit",
  "lore_plan_draft",
  "lore_plan_refine",
  "lore_plan_prototype",
  "lore_plan_validate",
  "lore_plan_approve",
  "lore_plan_reopen",
  "lore_assemble_context",
  "lore_search_context",
  "lore_search_memory",
  "lore_read_memory",
  "lore_list_memories",
  "lore_query_graph",
  "lore_explain_code",
  "lore-query-trace",
  "lore_search_tickets",
  "lore_next_ready_issue",
  "lore_list_repos",
  "lore_list_runs",
  "lore_get_run",
  "lore_get_run_assets",
  "lore_get_run_blob",
  "lore_get_run_node_logs",
  "lore_get_run_transcript",
  "lore_get_ci_failures",
  "lore_get_ci_job_log",
  "lore_get_pr_status",
  "lore_versions",
]);

type Handler = (request: unknown, extra: unknown) => Promise<unknown>;

/** Wraps the server's tool list and tool call so a signed-in person is listed and served only the people tools; any other caller is untouched. */
export function offerOnlyPeopleTools(server: McpServer): void {
  const handlers = (
    server.server as unknown as { _requestHandlers: Map<string, Handler> }
  )._requestHandlers;
  const lister = handlers.get("tools/list");
  const caller = handlers.get("tools/call");

  if (lister) {
    handlers.set("tools/list", peopleToolList(lister));
  }

  if (caller) {
    handlers.set("tools/call", peopleToolCall(caller));
  }
}

function peopleToolList(inner: Handler): Handler {
  return async (request, extra) => {
    const result = (await inner(request, extra)) as {
      tools: Array<{ name: string }>;
    };

    if (!personCaller.getStore()) {
      return result;
    }

    return {
      ...result,
      tools: result.tools.filter((tool) => PEOPLE_TOOLS.has(tool.name)),
    };
  };
}

function peopleToolCall(inner: Handler): Handler {
  return async (request, extra) => {
    const name = (request as { params?: { name?: string } }).params?.name;

    const served =
      !personCaller.getStore() ||
      (name !== undefined && PEOPLE_TOOLS.has(name));

    return served ? inner(request, extra) : refusalFor(name);
  };
}

function refusalFor(name: string | undefined) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `${name ?? "This tool"} is not offered to people who connect through this gateway.`,
      },
    ],
  };
}
