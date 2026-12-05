import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUNTIME_DEPENDENCIES = [
  "@modelcontextprotocol/sdk",
  "glob",
  "yaml",
  "zod",
];
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"),
) as {
  version: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

interface Metafile {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports: { path: string; external?: boolean }[] }>;
}

const RELEASE_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bundle-build-test", version: "1" },
  },
};

function startOf(file: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolveStart, reject) => {
    const server = spawn(process.execPath, [file], {
      env: {
        PATH: process.env.PATH,
        HOME: join(file, ".."),
        LORE_API_URL: "http://127.0.0.1:9",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";

    server.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    server.on("error", reject);
    server.on("exit", (code) => reject(new Error(`the bundle exited ${code}`)));
    server.stdout.once("data", (chunk: Buffer) => {
      server.removeAllListeners("exit");
      server.kill();
      resolveStart({ stdout: chunk.toString(), stderr });
    });
    server.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

describe("the adapter's bundle build", () => {
  let folder: string;
  let inputs: string[];
  let externalImports: string[];

  beforeAll(async () => {
    mkdirSync(join(PACKAGE_ROOT, "dist"), { recursive: true });
    folder = mkdtempSync(join(PACKAGE_ROOT, "dist", "bundle-test-"));
    const metafilePath = join(folder, "meta.json");

    spawnSync(
      process.execPath,
      ["esbuild.mjs", join(folder, "index.js"), metafilePath],
      {
        cwd: PACKAGE_ROOT,
        env: { ...process.env, GITHUB_SHA: RELEASE_COMMIT },
      },
    );
    const metafile = JSON.parse(readFileSync(metafilePath, "utf8")) as Metafile;

    rmSync(metafilePath);
    inputs = Object.keys(metafile.inputs);
    externalImports = Object.values(metafile.outputs)
      .flatMap((output) => output.imports)
      .filter((imported) => imported.external)
      .map((imported) => imported.path);
  }, 60_000);

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("writes index.js and a templates folder, and no other file", () => {
    expect(readdirSync(folder).sort()).toEqual(["index.js", "templates"]);
  });

  it("copies default, implementation, research and review to templates, byte for byte", () => {
    const shipped = resolve(PACKAGE_ROOT, "../../libs/server-core/templates");

    expect(readdirSync(join(folder, "templates")).sort()).toEqual([
      "default.yaml",
      "implementation.yaml",
      "research.yaml",
      "review.yaml",
    ]);
    expect(
      readdirSync(shipped).map((file) =>
        readFileSync(join(folder, "templates", file), "utf8"),
      ),
    ).toEqual(
      readdirSync(shipped).map((file) =>
        readFileSync(join(shipped, file), "utf8"),
      ),
    );
  });

  it("answers the initialize as version 0.0.0-dev, the unstamped manifest's", async () => {
    const { stdout } = await startOf(join(folder, "index.js"));

    expect(JSON.parse(stdout.split("\n")[0])).toMatchObject({
      result: { serverInfo: { version: "0.0.0-dev" } },
    });
  }, 30_000);

  it("carries the commit Actions names in GITHUB_SHA", () => {
    expect(readFileSync(join(folder, "index.js"), "utf8")).toContain(
      `"${RELEASE_COMMIT}"`,
    );
  });

  it("carries the checkout's HEAD, and not an empty commit, when GITHUB_SHA is empty", () => {
    const outfile = join(folder, "local", "index.js");
    const head = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
    }).stdout.trim();

    spawnSync(process.execPath, ["esbuild.mjs", outfile], {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, GITHUB_SHA: "" },
    });
    const bundled = readFileSync(outfile, "utf8");

    rmSync(join(folder, "local"), { recursive: true });
    expect(bundled).toContain(`"${head}"`);
    expect(bundled).not.toContain(`"${RELEASE_COMMIT}"`);
  }, 60_000);

  it("removes a template a previous build left behind", () => {
    const outfile = join(folder, "rebuilt", "index.js");
    const stale = join(folder, "rebuilt", "templates", "retired.yaml");

    mkdirSync(join(folder, "rebuilt", "templates"), { recursive: true });
    writeFileSync(stale, "name: retired\n");
    spawnSync(process.execPath, ["esbuild.mjs", outfile], {
      cwd: PACKAGE_ROOT,
    });

    expect(readdirSync(join(folder, "rebuilt", "templates")).sort()).toEqual([
      "default.yaml",
      "implementation.yaml",
      "research.yaml",
      "review.yaml",
    ]);
    rmSync(join(folder, "rebuilt"), { recursive: true });
  }, 60_000);

  it("loads the 4 templates beside it at start and says so on stderr, never on stdout", async () => {
    const started = await startOf(join(folder, "index.js"));

    expect(started.stderr).toContain(
      "[context-assembly] Loaded 4 templates: default, implementation, research, review",
    );
    expect(started.stderr).not.toContain("Templates directory not found");
    expect(started.stdout.startsWith('{"')).toBe(true);
  }, 30_000);

  it("answers an MCP initialize as @re-cinq/lore-mcp when node runs the one file as an ES module", async () => {
    const { stdout } = await startOf(join(folder, "index.js"));

    expect(JSON.parse(stdout.split("\n")[0])).toMatchObject({
      id: 1,
      result: { serverInfo: { name: "@re-cinq/lore-mcp" } },
    });
  }, 30_000);

  it("holds the source of lore-shared and lore-server-core", () => {
    expect(inputs).toEqual(
      expect.arrayContaining([
        "../../libs/server-core/src/work/context/context-assembly.ts",
        "../../libs/shared/src/domain/github-host.ts",
      ]),
    );
  });

  it("holds no built file of a workspace library", () => {
    expect(inputs.filter((input) => /libs\/[^/]+\/dist\//.test(input))).toEqual(
      [],
    );
  });

  it("leaves the MCP SDK, zod, yaml and glob outside the file", () => {
    const packagesInside = inputs
      .map((input) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1])
      .filter((name) => RUNTIME_DEPENDENCIES.includes(name ?? ""));

    expect(packagesInside).toEqual([]);
    expect(externalImports).toEqual(
      expect.arrayContaining([
        "zod",
        "yaml",
        "@modelcontextprotocol/sdk/server/stdio.js",
      ]),
    );
  });

  it("imports no workspace library but the gateway's Prometheus module", () => {
    expect(
      externalImports.filter((imported) => imported.startsWith("@re-cinq/")),
    ).toEqual(["@re-cinq/lore-shared/otel/prometheus-metrics.js"]);
  });

  it("writes index.js and templates alone when it is given no metafile path", () => {
    const outfile = join(folder, "no-metafile", "index.js");
    const run = spawnSync(process.execPath, ["esbuild.mjs", outfile], {
      cwd: PACKAGE_ROOT,
    });

    expect(run.status).toBe(0);
    expect(readdirSync(join(folder, "no-metafile")).sort()).toEqual([
      "index.js",
      "templates",
    ]);
    rmSync(join(folder, "no-metafile"), { recursive: true });
  }, 60_000);

  it("exits 1 and writes nothing when it is given no output path", () => {
    const run = spawnSync(process.execPath, ["esbuild.mjs"], {
      cwd: PACKAGE_ROOT,
    });

    expect(run.status).toBe(1);
    expect(readdirSync(folder).sort()).toEqual(["index.js", "templates"]);
  });

  it("keeps the gateway's import of the Prometheus module as an import", () => {
    expect(externalImports).toContain(
      "@re-cinq/lore-shared/otel/prometheus-metrics.js",
    );
  });
});

describe("the adapter's manifest", () => {
  it("names the MCP SDK, glob, yaml and zod as its only dependencies", () => {
    expect(Object.keys(manifest.dependencies).sort()).toEqual(
      [...RUNTIME_DEPENDENCIES].sort(),
    );
  });

  it("names lore-shared and lore-server-core as devDependencies", () => {
    expect(manifest.devDependencies).toMatchObject({
      "@re-cinq/lore-shared": "*",
      "@re-cinq/lore-server-core": "*",
    });
  });

  it("is at version 0.0.0, which a release stamps and a checkout build reads as 0.0.0-dev", () => {
    expect(manifest.version).toBe("0.0.0");
  });

  it("bundles to dist/index.js with esbuild.mjs and keeps tsc as build", () => {
    expect(manifest.scripts).toMatchObject({
      bundle: "node esbuild.mjs dist/index.js",
      build: "tsc",
    });
  });
});

describe("the gateway image", () => {
  const dockerfile = readFileSync(join(PACKAGE_ROOT, "Dockerfile"), "utf8");

  it("builds the adapter with the tsc build and never with the bundle", () => {
    expect(dockerfile).toContain(
      "RUN npm run build --workspace=@re-cinq/lore-mcp",
    );
    expect(dockerfile).not.toMatch(/esbuild|npm run bundle/);
  });

  it("installs the workspace libraries the adapter now names as devDependencies", () => {
    expect(dockerfile).toContain(
      "RUN npm ci --ignore-scripts --workspace=@re-cinq/lore-sdk --workspace=@re-cinq/lore-shared --workspace=@re-cinq/lore-server-core --workspace=@re-cinq/lore-mcp",
    );
    expect(dockerfile).not.toContain("--omit=dev");
  });
});
