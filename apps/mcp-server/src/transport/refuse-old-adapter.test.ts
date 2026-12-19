import { afterEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  forgetOldestAdapter,
  recordOldestAdapter,
} from "@re-cinq/lore-server-core/outbound/oldest-adapter.js";
import { refuseOldAdapter } from "./refuse-old-adapter.js";

async function callEcho(adapterVersion: string | undefined) {
  const server = new McpServer({ name: "t", version: "1" });

  server.tool("echo", "echoes", () => ({
    content: [{ type: "text" as const, text: "the API's own answer" }],
  }));
  refuseOldAdapter(server, adapterVersion);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });

  await server.connect(serverSide);
  await client.connect(clientSide);

  return client.callTool({ name: "echo", arguments: {} });
}

describe("refuseOldAdapter", () => {
  afterEach(() => forgetOldestAdapter());

  it("never runs the tool of adapter 2.3.0 once the API has named 2.4.0", async () => {
    const runs: string[] = [];
    const server = new McpServer({ name: "t", version: "1" });

    server.tool("write", "writes", () => {
      runs.push("write");

      return { content: [{ type: "text" as const, text: "written" }] };
    });
    refuseOldAdapter(server, "2.3.0");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });

    await server.connect(serverSide);
    await client.connect(clientSide);
    recordOldestAdapter("2.4.0");
    await client.callTool({ name: "write", arguments: {} });

    expect(runs).toEqual([]);
  });

  it("answers a tool call of adapter 2.3.0 with the one line, once the API names 2.4.0", async () => {
    recordOldestAdapter("2.4.0");

    expect(await callEcho("2.3.0")).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Lore adapter 2.3.0 is older than 2.4.0, the oldest release this server serves: run `npx -y @re-cinq/lore-mcp@latest setup`, or `setup --local <checkout>` from a checkout of Lore.",
        },
      ],
    });
  });

  it("answers the tool's own result for adapter 2.4.0, equal to the oldest", async () => {
    recordOldestAdapter("2.4.0");

    expect(await callEcho("2.4.0")).toMatchObject({
      content: [{ text: "the API's own answer" }],
    });
  });

  it("answers the tool's own result for adapter 0.0.0-dev", async () => {
    recordOldestAdapter("2.4.0");

    expect(await callEcho("0.0.0-dev")).toMatchObject({
      content: [{ text: "the API's own answer" }],
    });
  });

  it("answers the tool's own result while no answer has named an oldest release", async () => {
    expect(await callEcho("2.3.0")).toMatchObject({
      content: [{ text: "the API's own answer" }],
    });
  });
});
