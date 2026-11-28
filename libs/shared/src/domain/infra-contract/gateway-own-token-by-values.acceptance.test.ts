import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const HOLDERS = ["lore-api", "lore-mcp-gateway"] as const;
const CHART_OF = {
  "lore-api": "lore-api-helm",
  "lore-mcp-gateway": "lore-mcp-helm",
};
const ONE_SECRET = { name: "lore-gateway-token", key: "token" };

interface SecretRef {
  name?: string;
  key?: string;
}

type Platform = Record<string, { gatewayTokenSecret?: SecretRef } | undefined>;

interface ExternalSecret {
  name: string;
  namespace: string;
  keys: Record<string, string>;
}

describe("The gateway's own token reaches the gateway and lore-api from one Secret the values name (FR-529)", () => {
  it("renders LORE_GATEWAY_TOKEN on lore-api and the gateway only when gatewayTokenSecret names a Secret, and the chart defaults name none", () => {
    expect(
      HOLDERS.map((holder) => ({
        holder,
        guarded: GUARDED_ENV.test(
          read(
            `deploy/chart/charts/${CHART_OF[holder]}/templates/deployment.yaml`,
          ),
        ),
        defaultRef: (
          parse(
            read(`deploy/chart/charts/${CHART_OF[holder]}/values.yaml`),
          ) as {
            gatewayTokenSecret?: SecretRef;
          }
        ).gatewayTokenSecret,
      })),
    ).toEqual(
      HOLDERS.map((holder) => ({
        holder,
        guarded: true,
        defaultRef: { name: "", key: "token" },
      })),
    );
  });

  it("generates the token in a default deploy/install, writes it to one Secret of the lore-api namespace and names that Secret for the gateway and for lore-api", () => {
    const install = parse(read("deploy/install/values.yaml")) as {
      secrets: { gatewayToken?: string };
      "lore-platform": Platform;
    };
    const written = read("deploy/install/templates/secrets.yaml")
      .split("\n")
      .filter((line) => line.includes('"data" (dict "token" $gatewayToken)'));

    expect({
      value: install.secrets.gatewayToken,
      named: namedBy(install["lore-platform"]),
      written,
    }).toEqual({
      value: "",
      named: [ONE_SECRET, ONE_SECRET],
      written: [
        '{{ include "lore-install.groupSecret" (dict "namespace" "lore-api" "name" "lore-gateway-token" "kind" "generated" "offline" $offline "setting" "secrets.gatewayToken" "inputs" (dict "token" $s.gatewayToken) "data" (dict "token" $gatewayToken)) }}',
      ],
    });
  });

  it("names the Secret for the internal cluster's gateway and lore-api and fills it from the Secret Manager key lore-gateway-token", () => {
    const internal = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as Platform & { platform: { externalSecrets: ExternalSecret[] } };

    expect({
      named: namedBy(internal),
      filledFrom: internal.platform.externalSecrets
        .filter((secret) => secret.name === ONE_SECRET.name)
        .map(({ namespace, keys }) => ({ namespace, keys })),
    }).toEqual({
      named: [ONE_SECRET, ONE_SECRET],
      filledFrom: [
        { namespace: "lore-api", keys: { token: "lore-gateway-token" } },
      ],
    });
  });
});

const GUARDED_ENV =
  /\{\{- if \.Values\.gatewayTokenSecret\.name \}\}\s+(#[^\n]*\s+)?- name: LORE_GATEWAY_TOKEN\s+valueFrom:\s+secretKeyRef:\s+name: \{\{ \.Values\.gatewayTokenSecret\.name \}\}\s+key: \{\{ \.Values\.gatewayTokenSecret\.key \}\}\s+\{\{- end \}\}/;

function namedBy(platform: Platform): Array<SecretRef | undefined> {
  return HOLDERS.map((holder) => platform[holder]?.gatewayTokenSecret);
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
