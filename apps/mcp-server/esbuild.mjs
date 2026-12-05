import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bakedBuild, definesOf } from "../../scripts/ci/baked-build.mjs";

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");

// Bundled from their TypeScript source, so the bundle needs no library build first.
const WORKSPACE_LIBRARIES = ["libs/shared", "libs/server-core", "libs/sdk"];

// What the published manifest names as dependencies stays out of the file.
const RUNTIME_DEPENDENCIES = [
  "@modelcontextprotocol/sdk",
  "zod",
  "yaml",
  "glob",
];

// The CommonJS packages inside the bundle call `require` for Node's own modules, which an ESM file lacks.
const REQUIRE_FOR_COMMONJS =
  'import { createRequire as loreCreateRequire } from "node:module"; const require = loreCreateRequire(import.meta.url);';

// Only the gateway loads it, and the gateway runs the tsc build (ADR-050).
const GATEWAY_ONLY_IMPORTS = [
  "@re-cinq/lore-shared/otel/prometheus-metrics.js",
];

function bundleOptions(outfile) {
  return {
    entryPoints: [resolve(PACKAGE_ROOT, "src/index.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    metafile: true,
    logLevel: "silent",
    banner: { js: `#!/usr/bin/env node\n${REQUIRE_FOR_COMMONJS}` },
    define: definesOf(
      bakedBuild({
        manifestVersion: manifestOf("apps/mcp-server").version,
        githubSha: process.env.GITHUB_SHA,
        head: () => headOf(REPO_ROOT),
      }),
    ),
    external: RUNTIME_DEPENDENCIES.flatMap((name) => [name, `${name}/*`]),
    plugins: [workspaceSource()],
  };
}

function manifestOf(directory) {
  return JSON.parse(
    readFileSync(resolve(REPO_ROOT, directory, "package.json"), "utf8"),
  );
}

function headOf(checkout) {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: checkout,
    encoding: "utf8",
  }).trim();
}

function workspaceSource() {
  const sources = WORKSPACE_LIBRARIES.flatMap(sourcesOf).sort(
    (a, b) => specificity(b.specifier) - specificity(a.specifier),
  );

  return {
    name: "workspace-source",
    setup(esbuild) {
      esbuild.onResolve({ filter: /^@re-cinq\/lore-/ }, ({ path }) => {
        if (GATEWAY_ONLY_IMPORTS.includes(path)) {
          return { path, external: true };
        }

        return {
          path: sources.map((candidate) => candidate.match(path)).find(Boolean),
        };
      });
    },
  };
}

function sourcesOf(directory) {
  const manifest = manifestOf(directory);

  return Object.entries(manifest.exports).map(([subpath, target]) => {
    const specifier =
      subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`;
    const source = resolve(REPO_ROOT, directory, sourceOf(target.default));

    return { specifier, match: matcherOf(specifier, source) };
  });
}

function sourceOf(distPath) {
  return distPath.replace(/^\.\/dist\//, "./src/").replace(/\.js$/, ".ts");
}

function matcherOf(specifier, source) {
  if (!specifier.includes("*")) {
    return (path) => (path === specifier ? source : undefined);
  }
  const [head, tail] = specifier.split("*");
  const [sourceHead, sourceTail] = source.split("*");

  return (path) =>
    path.startsWith(head) && path.endsWith(tail)
      ? `${sourceHead}${path.slice(head.length, path.length - tail.length)}${sourceTail}`
      : undefined;
}

function specificity(specifier) {
  return specifier.length - (specifier.includes("*") ? 1000 : 0);
}

// `node esbuild.mjs <outfile> [metafile]`: the second path receives esbuild's metafile, which the tests read.
const [outfile, metafilePath] = process.argv.slice(2);
const { metafile } = await build(bundleOptions(resolve(outfile)));

// The bundle has no libs/server-core beside it, so the context templates travel with it (loadDefaultTemplates). The folder is emptied first: the loader reads every file in it, a template removed since the last build included.
const templates = resolve(outfile, "../templates");

rmSync(templates, { recursive: true, force: true });
cpSync(resolve(REPO_ROOT, "libs/server-core/templates"), templates, {
  recursive: true,
});

if (metafilePath) {
  writeFileSync(metafilePath, JSON.stringify(metafile));
}
