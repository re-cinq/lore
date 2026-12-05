import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");

const SERVER_ONLY_PACKAGES = [
  "@google-cloud/storage",
  "dgraph-js-http",
  "web-tree-sitter",
  "tree-sitter-wasms",
  "pg",
  "@re-cinq/floor-client",
  "@opentelemetry/sdk-metrics",
  "@opentelemetry/sdk-node",
  "@opentelemetry/sdk-trace-base",
  "@opentelemetry/exporter-prometheus",
];

interface Metafile {
  inputs: Record<string, { imports: { path: string; kind: string }[] }>;
}

function packageOf(input: string): string | undefined {
  return /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
}

function serverOnlyPackagesIn(inputs: string[]): string[] {
  const inside = new Set(inputs.map(packageOf));

  return SERVER_ONLY_PACKAGES.filter((name) => inside.has(name));
}

describe("serverOnlyPackagesIn", () => {
  it("names pg, dgraph-js-http, web-tree-sitter, the floor client, the storage client and the OpenTelemetry SDK when an input comes from each", () => {
    expect(
      serverOnlyPackagesIn([
        "../../node_modules/pg/esm/index.mjs",
        "../../node_modules/dgraph-js-http/lib/index.js",
        "../../node_modules/web-tree-sitter/tree-sitter.js",
        "../../node_modules/@re-cinq/floor-client/dist/index.js",
        "../../node_modules/@google-cloud/storage/build/esm/src/index.js",
        "../../node_modules/@opentelemetry/sdk-metrics/build/src/index.js",
      ]),
    ).toEqual([
      "@google-cloud/storage",
      "dgraph-js-http",
      "web-tree-sitter",
      "pg",
      "@re-cinq/floor-client",
      "@opentelemetry/sdk-metrics",
    ]);
  });

  it("names nothing for @opentelemetry/api, pg-like names such as pgpass, and the adapter's own files", () => {
    expect(
      serverOnlyPackagesIn([
        "../../node_modules/@opentelemetry/api/build/esm/index.js",
        "../../node_modules/pgpass/lib/index.js",
        "src/transport/tools/pg/index.ts",
      ]),
    ).toEqual([]);
  });
});

describe("the adapter's bundle", () => {
  let folder: string;
  let metafile: Metafile;

  beforeAll(() => {
    mkdirSync(join(PACKAGE_ROOT, "dist"), { recursive: true });
    folder = mkdtempSync(join(PACKAGE_ROOT, "dist", "bundle-guard-"));
    spawnSync(
      process.execPath,
      ["esbuild.mjs", join(folder, "index.js"), join(folder, "meta.json")],
      { cwd: PACKAGE_ROOT },
    );
    metafile = JSON.parse(
      readFileSync(join(folder, "meta.json"), "utf8"),
    ) as Metafile;
  }, 60_000);

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("holds no file of pg, the dgraph client, tree-sitter, the floor client, the storage client or the OpenTelemetry SDK", () => {
    expect(serverOnlyPackagesIn(Object.keys(metafile.inputs))).toEqual([]);
  });

  it("holds @hapi/boom, @hapi/hoek and @opentelemetry/api and no other package", () => {
    expect(
      [...new Set(Object.keys(metafile.inputs).map(packageOf))]
        .filter(Boolean)
        .sort(),
    ).toEqual(["@hapi/boom", "@hapi/hoek", "@opentelemetry/api"]);
  });

  it("holds neither the lore-shared barrel nor the gateway's Prometheus module", () => {
    expect(
      Object.keys(metafile.inputs).filter(
        (input) =>
          input.endsWith("libs/shared/src/index.ts") ||
          input.endsWith("otel/prometheus-metrics.ts"),
      ),
    ).toEqual([]);
  });

  it("holds spec-trace-tools.ts, which local-manifest.ts imports dynamically", () => {
    expect(
      metafile.inputs["src/transport/tools/spec-trace/shared/local-manifest.ts"]
        .imports,
    ).toContainEqual(
      expect.objectContaining({
        path: "src/work/spec-trace/spec-trace-tools.ts",
        kind: "dynamic-import",
      }),
    );
    expect(Object.keys(metafile.inputs)).toContain(
      "src/work/spec-trace/spec-trace-tools.ts",
    );
  });
});
