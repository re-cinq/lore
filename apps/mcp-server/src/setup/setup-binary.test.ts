import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { testLaptop, type TestLaptop } from "./test-laptop.js";

const PACKAGE_ROOT = resolve(import.meta.dirname, "../..");
const BUILT_FROM = "feed1234feed1234feed1234feed1234feed1234";

describe("the bundled binary run with setup", () => {
  let packageFolder: string;
  let laptop: TestLaptop;

  function setUp(env: NodeJS.ProcessEnv, ...options: string[]) {
    return spawnSync(
      process.execPath,
      [join(packageFolder, "dist/index.js"), "setup", ...options],
      {
        cwd: packageFolder,
        env: { PATH: laptop.bin, HOME: laptop.context.home, ...env },
        input: "",
        encoding: "utf8",
      },
    );
  }

  beforeAll(() => {
    mkdirSync(join(PACKAGE_ROOT, "dist"), { recursive: true });
    packageFolder = mkdtempSync(join(PACKAGE_ROOT, "dist", "setup-test-"));
    spawnSync(
      process.execPath,
      ["esbuild.mjs", join(packageFolder, "dist/index.js")],
      { cwd: PACKAGE_ROOT, env: { ...process.env, GITHUB_SHA: BUILT_FROM } },
    );
  }, 60_000);

  afterAll(() => rmSync(packageFolder, { recursive: true, force: true }));

  beforeEach(() => {
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");
    cpSync(laptop.context.assets, join(packageFolder, "assets"), {
      recursive: true,
    });
    cpSync(
      join(PACKAGE_ROOT, "../../scripts/lore-merge-settings.js"),
      join(packageFolder, "assets/bin/lore-merge-settings.js"),
    );
  });

  afterEach(() => laptop.remove());

  it("installs from the assets beside dist, registers the Node it runs under, and exits 0", () => {
    const run = setUp({ LORE_API_URL: "https://lore-api.example.com" });

    expect({ status: run.status, stderr: run.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(
      JSON.parse(
        readFileSync(join(laptop.context.home, ".lore/installed.json"), "utf8"),
      ),
    ).toEqual({
      version: "0.0.0-dev",
      commit: BUILT_FROM,
      skills: ["lore-help", "lore-pr"],
      bin: ["lore-mcp", "lore-merge-settings.js", "lore-statusline.sh"],
      digests: {
        "lore-help": expect.stringMatching(/^[0-9a-f]{64}$/),
        "lore-pr": expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(laptop.callsOf("claude").at(-1)).toEqual(
      expect.arrayContaining([
        `LORE_NODE=${process.execPath}`,
        `LORE_NPX=${join(dirname(process.execPath), "npx")}`,
      ]),
    );
  });

  it("prints four lines, each with the lore prefix, and starts no MCP server", () => {
    const run = setUp({ LORE_API_URL: "https://lore-api.example.com" });
    const lines = run.stdout.split("\n").filter(Boolean);

    expect(lines.length).toBe(4);
    expect(lines.filter((line) => !line.startsWith("[lore] "))).toEqual([]);
    expect(run.stderr).not.toMatch(/MCP adapter ready|Loaded \d+ templates/);
  });

  it("exits 1 naming LORE_API_URL when none is set and stdin is no terminal", () => {
    const run = setUp({});

    expect({ status: run.status, stdout: run.stdout }).toEqual({
      status: 1,
      stdout:
        "[lore] Error: no Lore API URL. Run setup again with LORE_API_URL=<url> set.\n",
    });
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("run as setup --local . in the package folder, registers the Node it runs under with that folder's apps/mcp-server/dist/index.js", () => {
    const server = join(packageFolder, "apps/mcp-server/dist/index.js");

    mkdirSync(join(server, ".."), { recursive: true });
    cpSync(join(packageFolder, "dist/index.js"), server);

    const run = setUp(
      { LORE_API_URL: "https://lore-api.example.com" },
      "--local",
      ".",
    );

    expect(run.status, run.stdout).toBe(0);
    expect(laptop.callsOf("claude").at(-1)?.slice(-2)).toEqual([
      process.execPath,
      server,
    ]);
  });
});
