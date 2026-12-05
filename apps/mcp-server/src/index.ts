import { buildMcpServer } from "./transport/build-mcp-server.js";
import { startHttpGatewayFromEnv } from "./transport/http-transport.js";
import { startSkillsSync } from "./transport/skills-sync.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { dumpSessionLog } from "@re-cinq/lore-server-core/platform/session-tracker.js";
import { homedir } from "node:os";
import { runSetup } from "./setup/setup.js";
import { assetsBeside, refreshInstalledFiles } from "./work/install/refresh.js";
import { bakedBuild } from "./work/versions/baked-build.js";
import { processSetupContext } from "./setup/process-context.js";
import { loadDefaultTemplates } from "@re-cinq/lore-server-core/features/context/context-assembly.js";

// `setup` installs Lore on the laptop and exits (specs/npx-install FR-008). Otherwise it speaks MCP over stdio and proxies every data operation to LORE_API_URL (no DB pool; the OTel meter is registered only as the gateway); LORE_MCP_HTTP=1 serves it over Streamable HTTP instead, as a shared gateway for agent pods.
async function main() {
  if (process.argv[2] === "setup") {
    process.exitCode = await runSetup(processSetupContext(import.meta.dirname));

    return;
  }
  loadDefaultTemplates();

  if (httpGatewayRequested()) {
    startHttpGatewayFromEnv(process.env);

    return;
  }
  await startStdioAdapter();
}

// Both spellings are accepted because the value is set by hand in Helm values as well as by the chart.
function httpGatewayRequested(): boolean {
  return (
    process.env.LORE_MCP_HTTP === "1" || process.env.LORE_MCP_HTTP === "true"
  );
}

async function startStdioAdapter(): Promise<void> {
  refreshInstalledFiles(
    { home: homedir(), assets: assetsBeside(import.meta.dirname) },
    bakedBuild(),
    (line) => console.error(line),
  );
  const server = buildMcpServer();
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error(
    "[lore] Local MCP adapter ready (stdio) — proxying to LORE_API_URL",
  );
  startSkillsSync();

  // Dump session log on exit (for the Stop hook to POST as an episode)
  const exitHandler = () => dumpSessionLog();

  process.on("SIGTERM", exitHandler);
  process.on("SIGINT", exitHandler);
  process.on("beforeExit", exitHandler);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
