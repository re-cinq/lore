import { enforceTrue } from "../../lib/enforce.js";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const SIGNING_KEY_MARKERS = [
  "FLOOR_GATEWAY_SIGNING_KEY",
  "GATEWAY_SIGNING_KEY",
  "gatewaySigningKey",
  "gateway_signing_key",
  "visitTokenSecret",
  "visit_token_secret",
];

const repoRoot = findRepoRoot(import.meta.url);

interface GatewayValuesShape {
  env?: Record<string, unknown>;
  floor?: { enabled?: boolean; apiUrl?: string };
}

describe("gateway token chart wiring and key-absence posture", () => {
  it("wires FLOOR_API_URL into lore-mcp-gateway with no gateway signing key on lore-mcp-gateway or lore-api", () => {
    const wiring = floorUrlWiring();
    const signingKeyFindings = collectSigningKeyFindings();

    expect({ ...wiring, signingKeyFindings }).toEqual({
      templateWiresFloorEnv: true,
      chartHasFloorUrl: true,
      installFloorUrl:
        "http://lore-floor-api.lore-floor.svc.cluster.local:8080",
      signingKeyFindings: [],
    });
  });
});

function floorUrlWiring(): {
  templateWiresFloorEnv: boolean;
  chartHasFloorUrl: boolean;
  installFloorUrl: string;
} {
  const gatewayTemplate = read(
    "deploy/chart/charts/lore-mcp-helm/templates/deployment.yaml",
  );
  const gatewayValues = parseYaml(
    read("deploy/chart/charts/lore-mcp-helm/values.yaml"),
  ) as GatewayValuesShape;
  const installValues = parseYaml(read("deploy/install/values.yaml")) as {
    "lore-platform"?: { "lore-mcp-gateway"?: GatewayValuesShape };
  };
  const installGateway = installValues["lore-platform"]?.["lore-mcp-gateway"];
  const chartFloorUrl = extractFloorUrl(gatewayValues);
  const templateWiresFloorEnv =
    gatewayTemplate.includes("FLOOR_API_URL") ||
    (gatewayTemplate.includes(".Values.env") && chartFloorUrl !== "");

  return {
    templateWiresFloorEnv,
    chartHasFloorUrl: chartFloorUrl.startsWith("http"),
    installFloorUrl: extractFloorUrl(installGateway),
  };
}

function extractFloorUrl(values: GatewayValuesShape | undefined): string {
  if (!values) {
    return "";
  }
  const candidate = values.floor?.apiUrl ?? values.env?.FLOOR_API_URL;

  return typeof candidate === "string" ? candidate : "";
}

function collectSigningKeyFindings(): string[] {
  const installValues = parseYaml(read("deploy/install/values.yaml")) as {
    "lore-platform"?: Record<string, unknown>;
  };
  const clusterValues = parseYaml(
    read("deploy/clusters/internal-cluster.values.yaml"),
  ) as Record<string, unknown>;
  const platform = installValues["lore-platform"] ?? {};
  const scopedConfigs: Record<string, string> = {
    "lore-mcp-helm/deployment.yaml": read(
      "deploy/chart/charts/lore-mcp-helm/templates/deployment.yaml",
    ),
    "lore-mcp-helm/values.yaml": read(
      "deploy/chart/charts/lore-mcp-helm/values.yaml",
    ),
    "lore-api-helm/deployment.yaml": read(
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    ),
    "lore-api-helm/values.yaml": read(
      "deploy/chart/charts/lore-api-helm/values.yaml",
    ),
    "install/values.yaml#lore-mcp-gateway": JSON.stringify(
      platform["lore-mcp-gateway"] ?? {},
    ),
    "install/values.yaml#lore-api": JSON.stringify(platform["lore-api"] ?? {}),
    "internal-cluster.values.yaml#lore-mcp-gateway": JSON.stringify(
      clusterValues["lore-mcp-gateway"] ?? {},
    ),
    "internal-cluster.values.yaml#lore-api": JSON.stringify(
      clusterValues["lore-api"] ?? {},
    ),
  };

  return Object.entries(scopedConfigs).flatMap(([surface, text]) =>
    SIGNING_KEY_MARKERS.filter((marker) => text.includes(marker)).map(
      (marker) => `${surface}:${marker}`,
    ),
  );
}

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    const hasInfra = existsSync(path.join(dir, "infra"));
    const hasWorkflows = existsSync(path.join(dir, ".github"));

    if (hasInfra && hasWorkflows) {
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
    `gateway-token-posture: expected manifest is missing — ${full}`,
  );

  return readFileSync(full, "utf8");
}
