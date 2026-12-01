import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerQueryTraceTool } from "./query-trace.js";

const EXPECTED_DESCRIPTION =
  "READ side of spec-traceability: returns per-statement coverage for a spec — which tests validate each statement and which are drifted or violated. Read-only; executes and builds nothing. The graph is (re)projected by CI — specs/adrs on push, tests via lore-tests.yml — not by an MCP tool. Instead: to enumerate or run tests locally use lore_list_tests / lore_run_test.";

describe("lore-query-trace registration", () => {
  it("registers the verbatim tool description from the spec", async () => {
    const client = await connectedClient();

    const { tools } = await client.listTools();
    const tool = tools.find((entry) => entry.name === "lore-query-trace");

    expect(tool?.description).toBe(EXPECTED_DESCRIPTION);
  });
});

async function connectedClient() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = new McpServer({ name: "lore", version: "1" });
  const client = new Client({ name: "test", version: "1" });

  registerQueryTraceTool(server, "agent");
  await server.connect(serverSide);
  await client.connect(clientSide);

  return client;
}
