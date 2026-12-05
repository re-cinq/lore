import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const BAKED_DEV = 'false ? void 0 : "0.0.0-dev"';
const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "refresh-test", version: "1" },
  },
};

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function started(bundle: string, home: string): Promise<string> {
  return new Promise((resolveStart, reject) => {
    const server = spawn(process.execPath, [bundle], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LORE_API_URL: "http://127.0.0.1:9",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";

    server.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    server.on("error", reject);
    server.stdout.once("data", () => {
      server.kill();
      resolveStart(stderr);
    });
    server.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

describe("the bundled adapter at start", () => {
  let folder: string;
  let home: string;
  let stderrOfRelease: string;

  beforeAll(async () => {
    mkdirSync(join(PACKAGE_ROOT, "dist"), { recursive: true });
    folder = mkdtempSync(join(PACKAGE_ROOT, "dist", "refresh-test-"));
    home = join(folder, "home");
    spawnSync(
      process.execPath,
      ["esbuild.mjs", join(folder, "dist/index.js")],
      {
        cwd: PACKAGE_ROOT,
      },
    );

    const devBundle = readFileSync(join(folder, "dist/index.js"), "utf8");

    expect(devBundle.split(BAKED_DEV).length).toBe(2);
    write(
      join(folder, "dist/release.js"),
      devBundle.replace(BAKED_DEV, 'false ? void 0 : "2.4.0"'),
    );
    write(join(folder, "assets/bin/lore-mcp"), "launcher 2.4.0\n");
    write(
      join(folder, "assets/skills/lore-help/SKILL.md"),
      "# lore-help 2.4.0\n",
    );
    write(join(home, ".lore/bin/lore-mcp"), "launcher 2.3.0\n");
    write(
      join(home, ".lore/installed.json"),
      JSON.stringify({
        version: "2.3.0",
        commit: "old1234",
        skills: [],
        bin: ["lore-mcp"],
      }),
    );
    stderrOfRelease = await started(join(folder, "dist/release.js"), home);
  }, 120_000);

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("started as release 2.4.0 on a laptop recorded at 2.3.0, writes the scripts and skills of 2.4.0 before it answers", () => {
    expect(readFileSync(join(home, ".lore/bin/lore-mcp"), "utf8")).toBe(
      "launcher 2.4.0\n",
    );
    expect(
      readFileSync(join(home, ".claude/skills/lore-help/SKILL.md"), "utf8"),
    ).toBe("# lore-help 2.4.0\n");
    expect(stderrOfRelease).toContain(
      "[lore] Lore's scripts and skills went from release 2.3.0 to 2.4.0",
    );
  });

  it("started as 0.0.0-dev, the build of a checkout, leaves the files of 2.4.0 as they are", async () => {
    write(join(folder, "assets/bin/lore-mcp"), "launcher of a checkout\n");

    const stderr = await started(join(folder, "dist/index.js"), home);

    expect(readFileSync(join(home, ".lore/bin/lore-mcp"), "utf8")).toBe(
      "launcher 2.4.0\n",
    );
    expect(stderr).not.toContain("went from release");
  });
});
