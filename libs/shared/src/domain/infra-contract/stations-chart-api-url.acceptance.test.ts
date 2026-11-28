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
  env?: Record<string, string>;
}

describe("stations-helm LORE_API_URL default", () => {
  it("defaults LORE_API_URL to lore-api's in-cluster address in stations-helm values and renders values.env in _env.tpl", () => {
    const values = parse(
      read("deploy/chart/charts/stations-helm/values.yaml"),
    ) as StationsChartValues;
    const envTemplate = read(
      "deploy/chart/charts/stations-helm/templates/_env.tpl",
    );

    expect({
      loreApiUrl: values.env?.LORE_API_URL,
      rendersEnvMap: envTemplate.includes(
        "{{- range $key, $val := .Values.env }}",
      ),
      rendersEnvNameAndValue:
        envTemplate.includes("- name: {{ $key }}") &&
        envTemplate.includes("value: {{ $val | quote }}"),
    }).toEqual({
      loreApiUrl: "http://lore-api.lore-api.svc.cluster.local:3000",
      rendersEnvMap: true,
      rendersEnvNameAndValue: true,
    });
  });
});

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
