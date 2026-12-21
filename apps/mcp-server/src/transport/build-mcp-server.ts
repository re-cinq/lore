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
import { offerOnlyPeopleTools } from "./people-tools.js";
import { instructionsFor } from "./server-instructions.js";
import { refuseOldAdapter } from "./refuse-old-adapter.js";
import { apiTokenSourceFor } from "./gateway-own-token.js";
import type { ServerMode } from "./tools/shared/repo-scope.js";

export type { ServerMode };

/** How a gateway runs: `full` on a laptop, `agent` for the agent pods, `people` for signed-in people (ADR-057). People mode registers the agent tool set and offers a person only the plan tools and reading (people-tools.ts). */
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
  const server = createMcpInstance(gatewayMode);

  configureModeAuth(server, gatewayMode);
  registerSharedTools(server, serverMode);

  if (serverMode === "full") {
    registerLaptopOnlyTools(server);
  }
  enforceToolScope(server);
  offerOnlyPeopleTools(server);
  refuseOldAdapter(server, bakedBuild()?.version);

  return server;
}

function toolModeOf(mode: GatewayMode): ServerMode {
  return mode === "full" ? "full" : "agent";
}

function createMcpInstance(mode: GatewayMode): McpServer {
  const instructions = instructionsFor(mode);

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
  registerPlanTools(server, mode);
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
