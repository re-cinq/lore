import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

interface UtopiaValues {
  enabled?: boolean;
  traceBackend?: string;
}

interface LoreApiChartValues {
  utopia?: UtopiaValues;
  knowledgeLayer?: string;
  resources?: {
    limits?: Record<string, unknown>;
    requests?: unknown;
  };
  env?: Record<string, unknown>;
}

interface ClusterValues {
  "lore-api"?: LoreApiChartValues;
}

const ENV_ONLY_WHEN_SET_INSIDE_UTOPIA_ENABLED =
  /\{\{- if \.Values\.utopia\.enabled \}\}\n[\s\S]*?\{\{- with \.Values\.utopia\.traceBackend \}\}\n\s+- name: LORE_TRACE_BACKEND\n\s+value: \{\{ \. \| quote \}\}\n\s+\{\{- end \}\}\n\s+\{\{- end \}\}\n/;

const KNOWLEDGE_LAYER_ONLY_WHEN_SET =
  /\{\{- with \.Values\.knowledgeLayer \}\}\n\s+- name: LORE_KNOWLEDGE_LAYER\n\s+value: \{\{ \. \| quote \}\}\n\s+\{\{- end \}\}\n\s+livenessProbe:/;

describe("lore-api LORE_TRACE_BACKEND by chart values", () => {
  it("renders LORE_TRACE_BACKEND from utopia.traceBackend only when it is set, leaves it empty by default and names both on the internal cluster", () => {
    const values = parse(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    ) as LoreApiChartValues;
    const cluster = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as ClusterValues;
    const deployment = read(
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );

    expect({
      chartDefault: values.utopia?.traceBackend,
      rendersOnlyWhenSet:
        ENV_ONLY_WHEN_SET_INSIDE_UTOPIA_ENABLED.test(deployment),
      renderedOnce: deployment.split("LORE_TRACE_BACKEND").length - 1,
      internalCluster: cluster["lore-api"]?.utopia,
    }).toMatchObject({
      chartDefault: "",
      rendersOnlyWhenSet: true,
      renderedOnce: 1,
      internalCluster: { enabled: true, traceBackend: "both" },
    });
  });

  it("renders LORE_KNOWLEDGE_LAYER once from knowledgeLayer only when it is set, outside the Utopia block, empty by default and on the internal cluster, so its comparison under traceBackend both keeps running", () => {
    const values = parse(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    ) as LoreApiChartValues;
    const cluster = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as ClusterValues;
    const deployment = read(
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );

    expect({
      chartDefault: values.knowledgeLayer,
      rendersOnlyWhenSet: KNOWLEDGE_LAYER_ONLY_WHEN_SET.test(deployment),
      renderedOnce: deployment.split("LORE_KNOWLEDGE_LAYER").length - 1,
      internalCluster: cluster["lore-api"]?.knowledgeLayer,
      internalTrace: cluster["lore-api"]?.utopia?.traceBackend,
    }).toEqual({
      chartDefault: "",
      rendersOnlyWhenSet: true,
      renderedOnce: 1,
      internalCluster: undefined,
      internalTrace: "both",
    });
  });

  it("gives lore-api a 1Gi memory request, a 2Gi limit and a 1536 MB heap on the internal cluster and leaves its CPU to the chart", () => {
    const cluster = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as ClusterValues;

    expect(cluster["lore-api"]?.resources).toEqual({
      requests: { memory: "1Gi" },
      limits: { memory: "2Gi" },
    });
    expect(cluster["lore-api"]?.env?.NODE_OPTIONS).toBe(
      "--max-old-space-size=1536",
    );
  });

  it("turns the coverage index on for the internal cluster, keeps its lag probe off and leaves both off by default", () => {
    const values = parse(
      read("deploy/chart/charts/lore-api-helm/values.yaml"),
    ) as LoreApiChartValues;
    const cluster = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as ClusterValues;

    expect({
      chartDefault: values.utopia,
      internalCluster: cluster["lore-api"]?.utopia,
    }).toMatchObject({
      chartDefault: { coverageIndexEnabled: false, lagProbeEnabled: false },
      internalCluster: { coverageIndexEnabled: true, lagProbeEnabled: false },
    });
  });
});

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
