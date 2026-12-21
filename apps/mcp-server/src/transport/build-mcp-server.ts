import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerMemoryTools } from "./tools/memory/index.js";
import { registerPlanTools } from "./tools/plan/index.js";
import { registerContextTools } from "./tools/context/index.js";
import { registerPipelineTools } from "./tools/pipeline/index.js";
import { registerRepoTools } from "./tools/repo/index.js";
import { registerUsageTools } from "./tools/usage/index.js";
import { registerSpecTraceTools } from "./tools/spec-trace/index.js";
import { registerSpecTraceLocalTools } from "./tools/spec-trace/index.local.js";
import { registerCiTools } from "./tools/ci/index.js";
import { registerTicketTools } from "./tools/tickets/index.js";
import { registerVersionsTools } from "./tools/versions/index.js";
import { bakedBuild } from "../work/versions/baked-build.js";
import { registerRunTools } from "./tools/runs/index.js";
import { registerAuthTools } from "./tools/auth/index.js";
import { setApiTokenSource } from "@re-cinq/lore-server-core/outbound/proxy.js";
import { enforceToolScope } from "./caller-scopes.js";
import { refuseOldAdapter } from "./refuse-old-adapter.js";
import { apiTokenSourceFor } from "./gateway-own-token.js";
import type { ServerMode } from "./tools/shared/repo-scope.js";

// Conventions that hold for every lore_ tool, stated once here instead of in each tool description to keep the always-loaded tool schema small. The session rules ride here too: the MCP client delivers instructions every session, where the systemPromptSuffix install.sh once wrote was never read.
const SERVER_INSTRUCTIONS = `Lore serves shared org context (conventions, ADRs, memories, facts, knowledge graph) plus a task pipeline to Claude Code. Tool names share the lore_ prefix as a namespace.

These hold for every lore_ tool, so individual descriptions omit them:
- Errors come back as text, never thrown.
- Every data operation is an HTTP call to LORE_API_URL (requires LORE_INGEST_TOKEN); this adapter holds no database. A few memory tools fall back to ~/.lore files when no API is configured.
- Read tools are cached; write tools invalidate the caches they touch.

Session rules:
1. First action: call lore_assemble_context with a query describing the task (one ordered bundle of conventions, ADRs, memories, facts and graph).
2. Before planning or building: call lore_search_memory, with several queries (exact terms, likely key names, broader descriptions); one empty search does not mean nothing exists.
3. During work: lore_search_context for patterns and history, lore_query_graph for entity relationships, lore_get_run and lore_get_run_node_logs for an assembly-line run's state and logs.
4. Before the session ends: lore_write_memory with key "session-summary/{repo}/{date}" for decisions, corrections and non-obvious learnings, and lore_write_episode with raw observations.

For full return shapes, path-specific argument behavior, and a "choosing between similar tools" matrix, see docs/mcp-tools-reference.md.`;

const SIGN_IN_INSTRUCTION =
  "When a tool answers that the person is not signed in to Lore, call lore_sign_in and show them the code and link it returns; lore_sign_out ends the session.";

export type { ServerMode };

/** How a gateway runs: `full` on a laptop, `agent` for the agent pods, `people` for signed-in people (ADR-057). People mode serves the agent tool set. */
export type GatewayMode = ServerMode | "people";

/** The mode LORE_MCP_SERVER_MODE names; anything else is `full`. */
export function gatewayModeOf(value: string | undefined): GatewayMode {
  return value === "agent" || value === "people" ? value : "full";
}

// Builds the McpServer; in `agent` mode the pipeline tools, local spec-trace runners are NOT registered.
export function buildMcpServer(
  opts: { serverMode?: GatewayMode } = {},
): McpServer {
  const gatewayMode = opts.serverMode ?? resolveServerMode();
  const serverMode = toolModeOf(gatewayMode);
  const server = createMcpInstance(serverMode);

  configureModeAuth(server, gatewayMode);
  registerSharedTools(server, serverMode);

  if (serverMode === "full") {
    registerLaptopOnlyTools(server);
  }
  enforceToolScope(server);
  refuseOldAdapter(server, bakedBuild()?.version);

  return server;
}

function toolModeOf(mode: GatewayMode): ServerMode {
  return mode === "full" ? "full" : "agent";
}

function createMcpInstance(serverMode: ServerMode): McpServer {
  const instructions =
    serverMode === "agent"
      ? SERVER_INSTRUCTIONS
      : `${SERVER_INSTRUCTIONS}\n\n${SIGN_IN_INSTRUCTION}`;

  return new McpServer(
    {
      name: "@re-cinq/lore-mcp",
      version: bakedBuild()?.version || process.env.LORE_BUILD_SHA || "dev",
    },
    { instructions },
  );
}

function configureModeAuth(server: McpServer, serverMode: GatewayMode): void {
  if (serverMode !== "full") {
    setApiTokenSource(apiTokenSourceFor(serverMode));

    return;
  }

  registerAuthTools(server);
}

// `agent` mode (the shared HTTP gateway for headless agent pods) omits tools that only make sense on a developer's machine or let an agent spawn more work.
function resolveServerMode(): GatewayMode {
  return gatewayModeOf(process.env.LORE_MCP_SERVER_MODE);
}

function registerSharedTools(server: McpServer, mode: ServerMode): void {
  registerContextTools(server, mode);
  registerMemoryTools(server, mode);
  registerPlanTools(server);
  registerSpecTraceTools(server, mode);
  registerUsageTools(server);
  registerRepoTools(server, mode);
  registerCiTools(server, mode);
  registerTicketTools(server, mode);
  registerVersionsTools(server);
  registerRunTools(server, mode);
}

// Registered only outside `agent` mode: they need a developer's own machine.
function registerLaptopOnlyTools(server: McpServer): void {
  registerPipelineTools(server);
  registerSpecTraceLocalTools(server);
}
