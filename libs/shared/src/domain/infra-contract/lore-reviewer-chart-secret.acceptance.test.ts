import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

interface StationsChartValues {
  loreReviewerSecret?: Record<string, string>;
}

interface ExternalSecretEntry {
  name?: string;
  namespace?: string;
  keys?: Record<string, string>;
}

interface ClusterValues {
  platform?: { externalSecrets?: ExternalSecretEntry[] };
}

const ENV_NAMES = [
  ["LORE_REVIEWER_APP_ID", "appIdKey"],
  ["LORE_REVIEWER_APP_PRIVATE_KEY", "privateKeyKey"],
  ["LORE_REVIEWER_APP_INSTALLATION_ID", "installationIdKey"],
] as const;

describe("lore-reviewer App credentials wiring", () => {
  it.extend({
    spec: "specs/platform-infrastructure/spec.md#lore-reviewer-app-credentials",
  })(
    "binds LORE_REVIEWER_APP_* to the optional lore-reviewer-app Secret in the chart, mirrors it in lore-stations on the internal cluster and lists its secrets as OPTIONAL in seed-secrets.sh",
    () => {
      const seed = read("scripts/infra/seed-secrets.sh");
      const optionalBlock = /OPTIONAL=\(([\s\S]*?)\n\)/.exec(seed)?.[1] ?? "";
      const optionalNames = optionalBlock
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"));
      const cluster = parse(
        read("deploy/clusters/internal-cluster.values.yaml"),
      ) as ClusterValues;
      const mirrored = (cluster.platform?.externalSecrets ?? []).find(
        (entry) =>
          entry.name === "lore-reviewer-app" &&
          entry.namespace === "lore-stations",
      );
      const values = parse(
        read("deploy/chart/charts/stations-helm/values.yaml"),
      ) as StationsChartValues;
      const envTemplate = read(
        "deploy/chart/charts/stations-helm/templates/_env.tpl",
      );

      expect({
        secret: values.loreReviewerSecret,
        envBindings: ENV_NAMES.map(([env, key]) => {
          const block = new RegExp(
            `- name: ${env}\\n\\s+valueFrom:\\n\\s+secretKeyRef:\\n\\s+name: \\{\\{ \\.Values\\.loreReviewerSecret\\.name \\}\\}\\n\\s+key: \\{\\{ \\.Values\\.loreReviewerSecret\\.${key} \\}\\}\\n\\s+optional: true`,
          );

          return [env, block.test(envTemplate)];
        }),
        mirroredKeys: mirrored?.keys,
        optionalSeeds: [
          "lore-reviewer-app-id",
          "lore-reviewer-app-private-key",
          "lore-reviewer-app-installation-id",
        ].map((name) => [name, optionalNames.includes(name)]),
      }).toEqual({
        secret: {
          name: "lore-reviewer-app",
          appIdKey: "app-id",
          privateKeyKey: "private-key",
          installationIdKey: "installation-id",
        },
        envBindings: ENV_NAMES.map(([env]) => [env, true]),
        mirroredKeys: {
          "app-id": "lore-reviewer-app-id",
          "private-key": "lore-reviewer-app-private-key",
          "installation-id": "lore-reviewer-app-installation-id",
        },
        optionalSeeds: [
          ["lore-reviewer-app-id", true],
          ["lore-reviewer-app-private-key", true],
          ["lore-reviewer-app-installation-id", true],
        ],
      });
    },
  );
});

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
