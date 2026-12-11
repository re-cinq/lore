import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

const THREE_MINUTES = 180;

interface Probe {
  httpGet?: { path?: string; port?: string };
  periodSeconds?: number;
  failureThreshold?: number;
}

describe("stations startup probe", () => {
  it("holds the liveness probe for at least 180 seconds of boot, checking /healthz on the http port", () => {
    const probe = startupProbeOf(
      read("deploy/chart/charts/stations-helm/templates/deployment.yaml"),
    );

    expect({
      path: probe.httpGet?.path,
      port: probe.httpGet?.port,
      coversThreeMinutes:
        (probe.periodSeconds ?? 10) * (probe.failureThreshold ?? 3) >=
        THREE_MINUTES,
    }).toEqual({ path: "/healthz", port: "http", coversThreeMinutes: true });
  });
});

function startupProbeOf(template: string): Probe {
  const block = /\n( +)startupProbe:\n((?:\1 +.*\n)+)/.exec(template);
  const parsed = parse(`startupProbe:\n${block?.[2] ?? ""}`) as {
    startupProbe?: Probe | null;
  };

  return parsed.startupProbe ?? {};
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
