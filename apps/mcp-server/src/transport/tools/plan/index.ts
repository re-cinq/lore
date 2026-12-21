import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ServerMode } from "../shared/repo-scope.js";
import { registerPlanReadTool } from "./plan-read.js";
import { registerPlanEditTool } from "./plan-edit.js";
import { registerPlanListTool } from "./plan-list.js";
import { registerPlanCreateTool } from "./plan-create.js";
import { registerPlanRunStartTools } from "./plan-run-starts.js";

export function registerPlanTools(server: McpServer, mode: ServerMode) {
  registerPlanListTool(server, mode);
  registerPlanCreateTool(server, mode);
  registerPlanReadTool(server);
  registerPlanEditTool(server);
  registerPlanRunStartTools(server, mode);
}
