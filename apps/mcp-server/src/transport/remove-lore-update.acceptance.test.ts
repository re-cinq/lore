import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer } from "./build-mcp-server.js";

const { originalHome, tempHome } = await vi.hoisted(async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const original = process.env.HOME;
  const dir = mkdtempSync(join(tmpdir(), "lore-remove-update-"));

  mkdirSync(join(dir, ".lore"), { recursive: true });
  writeFileSync(
    join(dir, ".lore", "mcp-build-head"),
    "0ld0000aaaabbbbccccddddeeeeffff0000111122" + String.fromCharCode(10),
  );
  process.env.HOME = dir;

  return { originalHome: original, tempHome: dir };
});

let apiServer: Server | null = null;

afterEach(async () => {
  vi.unstubAllEnvs();

  if (apiServer) {
    const closing = apiServer;

    apiServer = null;
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
});

afterAll(() => {
  rmSync(tempHome, { recursive: true, force: true });

  if (originalHome === undefined) {
    delete process.env.HOME;

    return;
  }
  process.env.HOME = originalHome;
});

describe("FR-023: Remove lore_update and the build marker", () => {
  it("omits lore_update from tools, tool descriptions, and server instructions in every mode", async () => {
    const [fullClient, agentClient] = await Promise.all([
      connectClient("full"),
      connectClient("agent"),
    ]);
    const [{ tools: fullTools }, { tools: agentTools }] = await Promise.all([
      fullClient.listTools(),
      agentClient.listTools(),
    ]);
    const instructionsMentionUpdate = /lore_update|lore_mcp_update_available/;

    expect({
      fullHasTool: fullTools.some((t) => t.name === "lore_update"),
      agentHasTool: agentTools.some((t) => t.name === "lore_update"),
      descriptionsWithUpdate: fullTools
        .filter((t) => t.description?.includes("lore_update"))
        .map((t) => t.name),
      fullInstructionsMentionUpdate: instructionsMentionUpdate.test(
        fullClient.getInstructions() ?? "",
      ),
      agentInstructionsMentionUpdate: instructionsMentionUpdate.test(
        agentClient.getInstructions() ?? "",
      ),
    }).toEqual({
      fullHasTool: false,
      agentHasTool: false,
      descriptionsWithUpdate: [],
      fullInstructionsMentionUpdate: false,
      agentInstructionsMentionUpdate: false,
    });
  });

  it("neither prefixes lore_mcp_update_available on lore_assemble_context nor reads ~/.lore/mcp-build-head in lore_versions", async () => {
    const api = await startFakeApi();

    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");

    const client = await connectClient("full");
    const assembleResult = await client.callTool({
      name: "lore_assemble_context",
      arguments: { query: "q", repo: "owner/repo" },
    });
    const assembleRequestedVersions = api.requests.includes("/api/versions");
    const versionsResult = await client.callTool({
      name: "lore_versions",
      arguments: {},
    });
    const versionsText = firstText(versionsResult);

    expect({
      assembleText: firstText(assembleResult),
      assembleRequestedVersions,
      versionsMentionsMarker: versionsText.includes("0ld0000"),
      versionsMentionsUpdate: versionsText.includes("lore_update"),
    }).toEqual({
      assembleText: "ASSEMBLED",
      assembleRequestedVersions: false,
      versionsMentionsMarker: false,
      versionsMentionsUpdate: false,
    });
  });

  it("removes tools/update, work/update, and scripts/lore-update.sh from the repository", () => {
    expect({
      toolsUpdateExists: readdirSync(
        resolve(import.meta.dirname, "tools"),
      ).includes("update"),
      workUpdateExists: readdirSync(
        resolve(import.meta.dirname, "../work"),
      ).includes("update"),
      updateScriptExists: readdirSync(
        resolve(import.meta.dirname, "../../../../scripts"),
      ).includes("lore-update.sh"),
    }).toEqual({
      toolsUpdateExists: false,
      workUpdateExists: false,
      updateScriptExists: false,
    });
  });
});

async function connectClient(serverMode: "agent" | "full") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "acceptance", version: "1" });

  await buildMcpServer({ serverMode }).connect(serverSide);
  await client.connect(clientSide);

  return client;
}

async function startFakeApi() {
  const requests: string[] = [];

  apiServer = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    requests.push(pathname);
    res.setHeader("content-type", "application/json");

    if (pathname === "/api/context") {
      res.end(JSON.stringify({ text: "ASSEMBLED", sections: [] }));

      return;
    }

    if (pathname === "/api/versions") {
      res.end(
        JSON.stringify({
          lore: { "lore-api": { build: "abc1234", packages: {} } },
          latest: { build: "abc1234" },
          floor: { error: "not configured" },
          database: { migration: null, floorMigration: null },
          onFloor: { error: "not configured" },
          agentImage: null,
        }),
      );

      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) =>
    apiServer?.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (apiServer.address() as AddressInfo).port;

  return { url: `http://127.0.0.1:${port}`, requests };
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const contentItems = result.content as Array<{ type: string; text?: string }>;

  return contentItems[0]?.text ?? "";
}
