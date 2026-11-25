import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

interface InstallValues {
  "lore-platform": {
    "lore-api": { stationTokenSecret?: { name?: string; key?: string } };
    "lore-stations": {
      stationTokenSecret?: { name?: string; key?: string };
      env?: Record<string, string>;
    };
  };
}

describe("An install's stations can call lore-api (FR-507, FR-508)", () => {
  const platform = (parse(read("deploy/install/values.yaml")) as InstallValues)[
    "lore-platform"
  ];

  it("gives the stations lore-api's in-cluster address as LORE_API_URL", () => {
    expect(platform["lore-stations"].env?.LORE_API_URL).toBe(
      "http://lore-api.lore-api.svc.cluster.local:3000",
    );
  });

  it("gives lore-api the stations token in a Secret of its own, written with the value the stations present", () => {
    const secrets = read("deploy/install/templates/secrets.yaml");
    const stations = platform["lore-stations"].stationTokenSecret;
    const loreApi = platform["lore-api"].stationTokenSecret;
    const writtenFromStationToken = (namespace: string, name?: string) =>
      secrets.includes(
        `"namespace" "${namespace}" "name" "${name}" "kind" "generated" "offline" $offline "setting" "secrets.stationToken" "inputs" (dict "token" $s.stationToken) "data" (dict "token" $stationToken)`,
      );

    expect({
      stations,
      loreApi,
      stationsSecretWritten: writtenFromStationToken(
        "lore-stations",
        stations?.name,
      ),
      loreApiSecretWritten: writtenFromStationToken("lore-api", loreApi?.name),
    }).toEqual({
      stations: { name: "lore-station-token", key: "token" },
      loreApi: { name: "lore-api-station-token", key: "token" },
      stationsSecretWritten: true,
      loreApiSecretWritten: true,
    });
  });

  it("renders LORE_STATION_TOKEN into lore-api only when stationTokenSecret names a Secret", () => {
    const deployment = read(
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );
    const defaults = parse(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    ) as { stationTokenSecret?: { name?: string } };

    expect({
      guarded:
        /\{\{- if \.Values\.stationTokenSecret\.name \}\}\s+- name: LORE_STATION_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: \{\{ \.Values\.stationTokenSecret\.name \}\}\s+key: \{\{ \.Values\.stationTokenSecret\.key \}\}\s+\{\{- end \}\}/.test(
          deployment,
        ),
      defaultName: defaults.stationTokenSecret?.name,
    }).toEqual({ guarded: true, defaultName: "" });
  });
});

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
