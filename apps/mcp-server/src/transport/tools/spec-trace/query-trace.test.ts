import { describe, it, expect, afterEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("../shared/deps.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shared/deps.js")>()),
  proxyGetApi: vi.fn(),
}));

import { proxyGetApi } from "../shared/deps.js";
import {
  FAILURES_TOUCHING_RETIRED,
  registerQueryTraceTool,
} from "./query-trace.js";
import { toolHandlers } from "../shared/tool-test-helpers.js";

const proxy = vi.mocked(proxyGetApi);
const queryTrace = toolHandlers(registerQueryTraceTool, "agent")[
  "lore-query-trace"
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("lore-query-trace", () => {
  it("reads the document of spec specs/auth/spec.md through the read cache path", async () => {
    vi.stubEnv("LORE_CACHE_ENABLED", "false");
    proxy.mockResolvedValue({ ok: false, reason: "not_configured" });

    await queryTrace({ repo: "re-cinq/lore", spec: "specs/auth/spec.md" });

    expect(proxy.mock.calls).toEqual([
      ["/api/repos/re-cinq/lore/trace/document?path=specs%2Fauth%2Fspec.md"],
    ]);
  });

  it("asks for the tests covering src/auth/token.ts live", async () => {
    proxy.mockResolvedValue({ ok: false, reason: "not_configured" });

    await queryTrace({
      repo: "re-cinq/lore",
      tests_covering: "src/auth/token.ts",
    });

    expect(proxy.mock.calls[0][0]).toMatch(
      /^\/api\/repos\/re-cinq\/lore\/trace\/tests-covering\?/,
    );
  });

  it("answers the callers of runQueryTrace with the API's body", async () => {
    vi.stubEnv("LORE_CACHE_ENABLED", "false");
    proxy.mockResolvedValue({ ok: true, body: "runQueryTrace <- queryTrace" });

    const result = await queryTrace({
      repo: "re-cinq/lore",
      callers_of: "runQueryTrace",
    });

    expect(result.content[0].text).toBe("runQueryTrace <- queryTrace");
  });

  it("refuses a call with no repo in the agent gateway", async () => {
    const result = await queryTrace({ spec: "specs/auth/spec.md" });

    expect({
      text: result.content[0].text,
      proxied: proxy.mock.calls.length,
    }).toEqual({
      text: "No repo given. Pass repo as owner/name (e.g. 're-cinq/lore'): the shared Lore server has no checkout to detect it from.",
      proxied: 0,
    });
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

describe("lore-query-trace and the retired failures_touching", () => {
  it("answers a call naming failures_touching src/auth/token.ts that the failure history is gone, and reads nothing", async () => {
    const client = await connectedClient();

    const result = await client.callTool({
      name: "lore-query-trace",
      arguments: {
        repo: "re-cinq/lore",
        failures_touching: "src/auth/token.ts",
      },
    });

    expect({
      result: { isError: result.isError, content: result.content },
      proxied: proxy.mock.calls.length,
    }).toEqual({
      result: {
        isError: undefined,
        content: [{ type: "text", text: FAILURES_TOUCHING_RETIRED }],
      },
      proxied: 0,
    });
  });

  it("does not offer failures_touching in the input schema it lists", async () => {
    const client = await connectedClient();

    const { tools } = await client.listTools();

    expect(Object.keys(tools[0].inputSchema.properties ?? {})).toEqual([
      "spec",
      "tests_covering",
      "ranges",
      "branch",
      "callers_of",
      "callees_of",
      "depth",
      "statement",
      "repo",
    ]);
  });
});
