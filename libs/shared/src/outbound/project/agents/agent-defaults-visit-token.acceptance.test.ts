import { describe, expect, it } from "vitest";
import { loadAgentDefaults } from "./agent-defaults-files.js";
import { shippedFloorAgents } from "./pipeline-agents.js";

const EXPECTED_LORE_AGENTS = [
  "code-review",
  "code-review-recheck",
  "code-review-refine",
  "loop-dod",
  "loop-fix-ci",
  "loop-fix-review",
  "loop-sync",
  "loop-tdd-round",
  "loop-test-review",
  "onboard-author",
  "onboard-fix-ci",
  "plan-analyze",
  "plan-sketch",
  "plan-validate",
  "spec-analysis",
  "spec-rework",
  "spec-tickets-decompose",
  "spec-upkeep-fix-ci",
  "spec-upkeep-update-specs",
  "spec-write",
  "triage-decompose",
  "triage-diagnose",
  "triage-reproduce",
  "triage-verify",
] as const;

const ALLOWED_SCOPES = new Set(["context:read", "context:write"]);

describe("shipped agent definitions visit_token migration (FR-045)", () => {
  it("asks for a lore gateway token and omits headers_secret on every shipped agent definition that configures the lore MCP server", () => {
    const defaultsSummary = loadAgentDefaults()
      .map((agent) => loreServerSummary(agent.name, agent.config))
      .filter((summary) => summary !== null);
    const floorSummary = [...shippedFloorAgents()]
      .map(([name, settings]) => loreServerSummary(name, settings.config))
      .filter((summary) => summary !== null);
    const expected = EXPECTED_LORE_AGENTS.map((name) => ({
      name,
      transport: "http",
      url: "${LORE_MCP_URL}",
      headersSecret: undefined,
      audience: "lore",
      validScopes: true,
    }));

    expect(defaultsSummary).toEqual(expected);
    expect(floorSummary).toEqual(expected);
  });

  it("declares no disallowed_tools on shipped lore agents, leaving tool scoping to the gateway and visit_token scopes", () => {
    const defaultsWithDisallowed = loadAgentDefaults()
      .filter(
        (agent) =>
          findLoreServer(agent.config) &&
          agent.config?.disallowed_tools !== undefined,
      )
      .map((agent) => agent.name);
    const floorWithDisallowed = [...shippedFloorAgents()]
      .filter(
        ([, settings]) =>
          findLoreServer(settings.config) &&
          settings.config?.disallowed_tools !== undefined,
      )
      .map(([name]) => name);

    expect(defaultsWithDisallowed).toEqual([]);
    expect(floorWithDisallowed).toEqual([]);
  });
});

function loreServerSummary(
  name: string,
  config: Record<string, unknown> | null | undefined,
) {
  const server = findLoreServer(config);

  if (!server) {
    return null;
  }

  const visitToken = asRecord(server.visit_token);

  return {
    name,
    transport: server.transport,
    url: server.url,
    headersSecret: server.headers_secret,
    audience: visitToken?.audience,
    validScopes: hasValidScopes(visitToken),
  };
}

function findLoreServer(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> | undefined {
  const servers = config?.mcp_servers;

  if (!Array.isArray(servers)) {
    return undefined;
  }

  return servers.map(asRecord).find((server) => server?.name === "lore");
}

function hasValidScopes(
  visitToken: Record<string, unknown> | undefined,
): boolean {
  const scopes = visitToken?.scopes;

  if (!Array.isArray(scopes) || scopes.length === 0) {
    return false;
  }

  return scopes.every(
    (scope) => typeof scope === "string" && ALLOWED_SCOPES.has(scope),
  );
}

function asRecord(candidate: unknown): Record<string, unknown> | undefined {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    return undefined;
  }

  return candidate as Record<string, unknown>;
}
