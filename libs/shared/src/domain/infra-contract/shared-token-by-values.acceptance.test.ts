import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { enforceTrue } from "../../lib/enforce.js";

const SHARED_TOKEN_SECRET = "lore-ingest-token";

interface SecretRef {
  name?: string;
}

interface ChartValues {
  ingestTokenSecret?: SecretRef;
  mcpAuthTokenSecret?: SecretRef;
  stationTokenSecret?: SecretRef;
}

type PlatformValues = Record<string, ChartValues | undefined>;

const repoRoot = findRepoRoot(import.meta.url);

describe("The shared admin token is held only where the install's values name its Secret (FR-122)", () => {
  it("names no Secret for the shared admin token in the chart defaults", () => {
    expect({
      loreApi: chartValues("lore-api-helm").ingestTokenSecret?.name,
      gateway: chartValues("lore-mcp-helm").ingestTokenSecret?.name,
      gatewayInbound: chartValues("lore-mcp-helm").mcpAuthTokenSecret?.name,
      stationsToLoreApi: chartValues("stations-helm").stationTokenSecret?.name,
    }).toEqual({
      loreApi: "",
      gateway: "",
      gatewayInbound: "lore-mcp-auth-token",
      stationsToLoreApi: "lore-station-token",
    });
  });

  it("renders LORE_INGEST_TOKEN on lore-api and the gateway only inside a check that the values name its Secret", () => {
    expect(
      [
        "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
        "deploy/chart/charts/lore-mcp-helm/templates/deployment.yaml",
      ].map((template) => guardOfSharedTokenEnv(read(template))),
    ).toEqual([
      "{{- if .Values.ingestTokenSecret.name }}",
      "{{- if .Values.ingestTokenSecret.name }}",
    ]);
  });

  it("writes and names no Secret for the shared admin token in a default deploy/install", () => {
    const install = parseYaml(read("deploy/install/values.yaml")) as {
      secrets?: { ingestToken?: string };
      "lore-platform"?: PlatformValues;
    };
    const secretLines = read("deploy/install/templates/secrets.yaml")
      .split("\n")
      .map((line) => line.trim());
    const guard = secretLines.indexOf("{{- if $s.ingestToken }}");
    const firstUse = secretLines.findIndex(
      (line) =>
        line.includes(SHARED_TOKEN_SECRET) && !line.startsWith("{{- /*"),
    );

    expect({
      value: install.secrets?.ingestToken,
      named: namesOfSharedToken(install["lore-platform"] ?? {}),
      writtenOnlyWhenSet: guard >= 0 && firstUse > guard,
    }).toEqual({ value: "", named: [], writtenOnlyWhenSet: true });
  });

  it("keeps the shared admin token named for the internal cluster, on lore-api, the gateway and the stations", () => {
    const internal = parseYaml(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as PlatformValues;

    expect({
      named: namesOfSharedToken(internal),
      gatewayInbound: internal["lore-mcp-gateway"]?.mcpAuthTokenSecret?.name,
    }).toEqual({
      named: [
        "lore-api.ingestTokenSecret",
        "lore-mcp-gateway.ingestTokenSecret",
        "lore-stations.stationTokenSecret",
      ],
      gatewayInbound: "",
    });
  });
});

function namesOfSharedToken(platform: PlatformValues): string[] {
  const keys = [
    "ingestTokenSecret",
    "mcpAuthTokenSecret",
    "stationTokenSecret",
  ] as const;

  return ["lore-api", "lore-mcp-gateway", "lore-stations"].flatMap((chart) =>
    keys
      .filter((key) => platform[chart]?.[key]?.name === SHARED_TOKEN_SECRET)
      .map((key) => `${chart}.${key}`),
  );
}

function guardOfSharedTokenEnv(template: string): string {
  const lines = template.split("\n").map((line) => line.trim());
  const env = lines.indexOf("- name: LORE_INGEST_TOKEN");
  const open: string[] = [];

  for (const line of lines.slice(0, Math.max(env, 0))) {
    if (/^\{\{-? (if|range|with) /.test(line)) {
      open.push(line);
    }

    if (/^\{\{-? end -?\}\}$/.test(line)) {
      open.pop();
    }
  }

  return env < 0 ? "no LORE_INGEST_TOKEN entry" : (open.at(-1) ?? "unguarded");
}

function chartValues(chart: string): ChartValues {
  return parseYaml(
    read(`deploy/chart/charts/${chart}/values.yaml`),
  ) as ChartValues;
}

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
    `shared-token-by-values: expected file is missing: ${full}`,
  );

  return readFileSync(full, "utf8");
}
