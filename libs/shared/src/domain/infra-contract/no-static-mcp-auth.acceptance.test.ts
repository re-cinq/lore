import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { enforceTrue } from "../../lib/enforce.js";

interface ExternalSecretEntry {
  name?: string;
  target?: string;
  template?: {
    data?: Record<string, string>;
  };
  keys?: Record<string, string>;
}

interface InternalClusterValues {
  platform?: {
    externalSecrets?: ExternalSecretEntry[];
  };
  "lore-mcp-gateway"?: {
    mcpAuthTokenSecret?: unknown;
  };
}

interface InstallChartValues {
  secrets?: {
    mcpAuthToken?: unknown;
  };
  "lore-platform"?: {
    "lore-mcp-gateway"?: {
      mcpAuthTokenSecret?: unknown;
    };
  };
}

interface McpHelmValues {
  mcpAuthTokenSecret?: unknown;
}

const repoRoot = findRepoRoot(import.meta.url);

describe("Install chart and cluster values drop lore-mcp-auth and lore-mcp-auth-token (FR-046, SC-005)", () => {
  it.extend({ spec: "specs/visit-gateway-token/spec.md#FR-046" })(
    "writes no lore-mcp-auth key or lore-ingest-token into agent-secrets and drops lore-mcp-auth-token from the install chart",
    () => {
      const clusterValues = parseYaml(
        read("deploy/clusters/internal-cluster.values.yaml"),
      ) as InternalClusterValues;
      const agentSecretsEntries = (
        clusterValues.platform?.externalSecrets ?? []
      ).filter(
        (entry) =>
          entry.target === "agent-secrets" || entry.name === "agent-secrets",
      );
      const installValues = parseYaml(
        read("deploy/install/values.yaml"),
      ) as InstallChartValues;
      const installSecretsTemplate = read(
        "deploy/install/templates/secrets.yaml",
      );

      expect({
        agentSecretsCount: agentSecretsEntries.length,
        writesLoreMcpAuthKey: agentSecretsEntries.some((entry) =>
          Object.hasOwn(entry.template?.data ?? {}, "lore-mcp-auth"),
        ),
        mapsLoreIngestToken: agentSecretsEntries.some((entry) =>
          Object.values(entry.keys ?? {}).includes("lore-ingest-token"),
        ),
        installSecretsMcpAuthToken: installValues.secrets?.mcpAuthToken,
        templateMentionsLoreMcpAuthToken: installSecretsTemplate.includes(
          "lore-mcp-auth-token",
        ),
        templateMentionsMcpAuthToken:
          installSecretsTemplate.includes("mcpAuthToken"),
      }).toEqual({
        agentSecretsCount: 1,
        writesLoreMcpAuthKey: false,
        mapsLoreIngestToken: false,
        installSecretsMcpAuthToken: undefined,
        templateMentionsLoreMcpAuthToken: false,
        templateMentionsMcpAuthToken: false,
      });
    },
  );

  it.extend({ spec: "specs/visit-gateway-token/spec.md#SC-005" })(
    "removes mcpAuthTokenSecret and LORE_MCP_AUTH_TOKEN from the MCP gateway chart and install values",
    () => {
      const mcpHelmValues = parseYaml(
        read("deploy/chart/charts/lore-mcp-helm/values.yaml"),
      ) as McpHelmValues;
      const installValues = parseYaml(
        read("deploy/install/values.yaml"),
      ) as InstallChartValues;
      const mcpDeployment = read(
        "deploy/chart/charts/lore-mcp-helm/templates/deployment.yaml",
      );

      expect({
        chartMcpAuthTokenSecret: mcpHelmValues.mcpAuthTokenSecret,
        installMcpAuthTokenSecret:
          installValues["lore-platform"]?.["lore-mcp-gateway"]
            ?.mcpAuthTokenSecret,
        deploymentHasLoreMcpAuthTokenEnv: mcpDeployment.includes(
          "LORE_MCP_AUTH_TOKEN",
        ),
        deploymentHasMcpAuthTokenSecret:
          mcpDeployment.includes("mcpAuthTokenSecret"),
      }).toEqual({
        chartMcpAuthTokenSecret: undefined,
        installMcpAuthTokenSecret: undefined,
        deploymentHasLoreMcpAuthTokenEnv: false,
        deploymentHasMcpAuthTokenSecret: false,
      });
    },
  );
});

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    if (
      existsSync(path.join(dir, "infra")) &&
      existsSync(path.join(dir, ".github"))
    ) {
      return dir;
    }

    const parent = path.dirname(dir);

    enforceTrue(
      parent !== dir,
      Error,
      "repo root containing both infra/ and .github/ was not found above the test file",
    );
    dir = parent;
  }
}

function read(relPath: string): string {
  const full = path.join(repoRoot, relPath);

  enforceTrue(
    existsSync(full),
    Error,
    `no-static-mcp-auth: expected file is missing: ${full}`,
  );

  return readFileSync(full, "utf8");
}
