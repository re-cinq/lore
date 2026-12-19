import { describe, it, expect, afterEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "./build-mcp-server.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function connected(serverMode: "agent" | "full") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });

  await buildMcpServer({ serverMode }).connect(serverSide);
  await client.connect(clientSide);

  return client;
}

describe("buildMcpServer", () => {
  it("names its version after the LORE_BUILD_SHA it was built from", async () => {
    vi.stubEnv("LORE_BUILD_SHA", "abc1234");

    const client = await connected("agent");

    expect(client.getServerVersion()?.version).toBe("abc1234");
  });

  it("names its version dev outside an image", async () => {
    vi.stubEnv("LORE_BUILD_SHA", "");

    const client = await connected("full");

    expect(client.getServerVersion()?.version).toBe("dev");
  });

  it("carries the session rules in its instructions, with no self-update offer", async () => {
    const client = await connected("full");

    expect(client.getInstructions()).toEqual(
      expect.stringContaining("lore_assemble_context"),
    );
    expect(client.getInstructions()).not.toContain("lore_update");
  });

  it("serves lore_versions on the gateway too", async () => {
    const client = await connected("agent");
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toContain("lore_versions");
  });

  it("serves lore_search_tickets on the gateway, so agent pods search before filing", async () => {
    const client = await connected("agent");
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toContain("lore_search_tickets");
  });

  it("omits laptop-only pipeline tools and lore_create_pipeline_task in agent mode", async () => {
    const [agentClient, fullClient] = await Promise.all([
      connected("agent"),
      connected("full"),
    ]);
    const agentNames = (await agentClient.listTools()).tools.map(
      (tool) => tool.name,
    );
    const fullNames = (await fullClient.listTools()).tools.map(
      (tool) => tool.name,
    );

    expect(fullNames).toContain("lore_get_pipeline_status");
    expect(
      agentNames.filter((name) =>
        ["lore_create_pipeline_task", "lore_get_pipeline_status"].includes(
          name,
        ),
      ),
    ).toEqual([]);
  });
});
