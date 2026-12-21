import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { gatewayRoutes } from "@re-cinq/lore-shared/http/gateway-routes.js";
import { buildMcpServer } from "./build-mcp-server.js";
import { withCallerScopes } from "./caller-scopes.js";

const API = "https://lore-api.example.com";
const VISIT_SCOPES = ["context:read", "context:write"];

const WITHHELD = [
  "lore_agent_stats",
  "lore_get_analytics",
  "lore_ingest_files",
  "lore_list_repos",
  "lore_my_usage",
  "lore_onboard_repo",
  "lore_plan_approve",
  "lore_plan_create",
  "lore_plan_draft",
  "lore_plan_list",
  "lore_plan_prototype",
  "lore_plan_refine",
  "lore_plan_reopen",
  "lore_plan_validate",
  "lore_retry_station",
  "lore_versions",
];

const CALL_OF_EACH_OFFERED_TOOL: Record<string, Record<string, unknown>> = {
  lore_search_context: { query: "retry", repo: "acme/app" },
  lore_assemble_context: { query: "retry", repo: "acme/app" },
  lore_query_graph: { entity: "lore-api", repo: "acme/app" },
  lore_read_memory: { key: "k", repo: "acme/app" },
  lore_list_memories: { repo: "acme/app" },
  lore_search_memory: { query: "retry", repo: "acme/app" },
  lore_write_memory: { key: "k", value: "v", repo: "acme/app" },
  lore_write_episode: { content: "seen", ref: "acme/app#1" },
  lore_delete_memory: { key: "k", repo: "acme/app" },
  "lore-query-trace": { spec: "specs/a/spec.md", repo: "acme/app" },
  lore_explain_code: {
    path: "src/a.ts",
    start_line: 1,
    end_line: 2,
    code: "const a = 1;",
    repo: "acme/app",
  },
  lore_get_ci_failures: { repo: "acme/app", pr_number: 1 },
  lore_get_ci_job_log: { repo: "acme/app", job_id: 7 },
  lore_get_pr_status: { repo: "acme/app", pr_number: 1 },
  lore_get_run: { run_id: "run-1" },
  lore_get_run_assets: { run_id: "run-1" },
  lore_get_run_blob: { run_id: "run-1", hash: `sha256-${"a".repeat(64)}` },
  lore_get_run_node_logs: { run_id: "run-1", node: "floor-v1" },
  lore_get_run_transcript: { run_id: "run-1" },
  lore_list_runs: {},
  lore_next_ready_issue: { repo: "acme/app" },
  lore_plan_read: { plan_id: "plan-1" },
  lore_search_tickets: { query: "retry", repo: "acme/app" },
  lore_plan_edit: { plan_id: "plan-1", op: { type: "append-block" } },
};

const ROUTE_PATTERNS = gatewayRoutes().map((route) => ({
  route,
  pattern: new RegExp(
    `^${route.replace(/\{[^}]+\}/g, "[^/ ]+").replace(/\//g, "\\/")}$`,
  ),
}));

const listed = (call: string) =>
  ROUTE_PATTERNS.some(({ pattern }) => pattern.test(call));

let requested: string[] = [];

function recordedFetch(url: string, init?: { method?: string }) {
  const { pathname } = new URL(url);

  requested.push(`${init?.method ?? "GET"} ${pathname}`);

  return Promise.resolve(
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

const agentGateway = () => connected("agent");

async function connected(serverMode: "agent" | "full") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });

  await buildMcpServer({ serverMode }).connect(serverSide);
  await client.connect(clientSide);

  return client;
}

const namesOf = (listing: { tools: Array<{ name: string }> }) =>
  listing.tools.map((tool) => tool.name).sort();

async function routesCalledBy(client: Client, name: string) {
  requested = [];
  await withCallerScopes(VISIT_SCOPES, () =>
    client.callTool({ name, arguments: CALL_OF_EACH_OFFERED_TOOL[name] ?? {} }),
  );

  return [...new Set(requested)];
}

describe("the tools the gateway offers a visit token and the lore-api routes they call (FR-056, FR-059)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", recordedFetch);
    vi.stubEnv("LORE_API_URL", API);
    vi.stubEnv("LORE_INGEST_TOKEN", "tok");
    vi.stubEnv("LORE_CACHE_ENABLED", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("offers a token granted context:read and context:write every tool of the agent gateway but those withheld from a visit token, lore_ingest_files and a person's plan tools among them", async () => {
    const client = await agentGateway();
    const every = namesOf(await client.listTools());
    const offered = namesOf(
      await withCallerScopes(VISIT_SCOPES, () => client.listTools()),
    );

    expect({
      withheld: every.filter((name) => !offered.includes(name)),
      offeredButNeverCalledHere: offered.filter(
        (name) => !(name in CALL_OF_EACH_OFFERED_TOOL),
      ),
    }).toEqual({ withheld: WITHHELD, offeredButNeverCalledHere: [] });
  });

  it("offers a laptop, which binds no visit scopes, every one of the tools withheld from a visit token", async () => {
    const laptop = namesOf(await (await connected("full")).listTools());

    expect(WITHHELD.filter((name) => !laptop.includes(name))).toEqual([]);
  });

  it("refuses a token granted context:write a call of lore_ingest_files before lore-api is asked", async () => {
    const client = await agentGateway();

    requested = [];
    const answer = await withCallerScopes(VISIT_SCOPES, () =>
      client.callTool({
        name: "lore_ingest_files",
        arguments: { repo: "acme/app", files: ["README.md"] },
      }),
    );

    expect({ answer, requested }).toEqual({
      answer: {
        isError: true,
        content: [
          {
            type: "text",
            text: "Refused: lore_ingest_files declares no scope a visit token can hold.",
          },
        ],
      },
      requested: [],
    });
  });

  it("refuses a visit token a call of each of the withheld tools, a person's plan tools among them, before lore-api is asked", async () => {
    const client = await agentGateway();

    requested = [];
    const refused: string[] = [];

    for (const name of WITHHELD) {
      const answer = await withCallerScopes(VISIT_SCOPES, () =>
        client.callTool({ name, arguments: { repo: "acme/app" } }),
      );

      if (
        answer.isError &&
        JSON.stringify(answer.content).includes("Refused")
      ) {
        refused.push(name);
      }
    }

    expect({ refused, requested }).toEqual({
      refused: WITHHELD,
      requested: [],
    });
  });

  it("sends every tool a visit token is offered only to routes lore-api lets a gateway token reach, and each to one at least", async () => {
    const client = await agentGateway();
    const offered = namesOf(
      await withCallerScopes(VISIT_SCOPES, () => client.listTools()),
    );
    const unlisted: Record<string, string[]> = {};
    const silent: string[] = [];

    for (const name of offered) {
      const calls = await routesCalledBy(client, name);
      const outside = calls.filter((call) => !listed(call));

      if (outside.length > 0) {
        unlisted[name] = outside;
      }

      if (calls.length === 0) {
        silent.push(name);
      }
    }

    expect({ unlisted, silent }).toEqual({ unlisted: {}, silent: [] });
  });
});
