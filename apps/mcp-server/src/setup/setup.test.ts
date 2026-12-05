import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSetup } from "./setup.js";
import { testLaptop, type TestLaptop } from "./test-laptop.js";

const API_URL = "https://lore-api.example.com";

describe("setup", () => {
  let laptop: TestLaptop;

  function setUp(env: NodeJS.ProcessEnv = { LORE_API_URL: API_URL }) {
    Object.assign(laptop.context.env, env);

    return runSetup(laptop.context);
  }

  function inHome(path: string): string {
    return join(laptop.context.home, path);
  }

  beforeEach(() => {
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");
  });

  afterEach(() => laptop.remove());

  it("registers lore-context at user scope with the launcher, the API URL and the node and npx it ran under", async () => {
    expect(await setUp()).toBe(0);
    expect(laptop.callsOf("claude")).toEqual([
      ["mcp", "remove", "-s", "local", "lore-context"],
      ["mcp", "remove", "-s", "user", "lore-context"],
      [
        "mcp",
        "add",
        "-s",
        "user",
        "lore-context",
        "-e",
        `LORE_API_URL=${API_URL}`,
        "-e",
        `LORE_NODE=${join(laptop.nodeBin, "node")}`,
        "-e",
        `LORE_NPX=${join(laptop.nodeBin, "npx")}`,
        "--",
        inHome(".lore/bin/lore-mcp"),
      ],
    ]);
  });

  it("registers no CONTEXT_PATH and no token", async () => {
    await setUp({ LORE_API_URL: API_URL, LORE_INGEST_TOKEN: "secret" });

    expect(laptop.callsOf("claude").flat().join(" ")).not.toMatch(
      /CONTEXT_PATH|secret/,
    );
  });

  it("copies lore-mcp and lore-statusline.sh to ~/.lore/bin as executables", async () => {
    await setUp();

    expect(
      ["lore-mcp", "lore-statusline.sh"].map((script) => [
        readFileSync(inHome(`.lore/bin/${script}`), "utf8"),
        (statSync(inHome(`.lore/bin/${script}`)).mode & 0o777).toString(8),
      ]),
    ).toEqual([
      ["#!/bin/bash\necho launcher\n", "755"],
      ["#!/bin/bash\necho statusline\n", "755"],
    ]);
  });

  it("copies the skills lore-help and lore-pr to ~/.claude/skills, folders included", async () => {
    await setUp();

    expect(
      [
        "lore-help/SKILL.md",
        "lore-pr/SKILL.md",
        "lore-pr/notes/example.md",
      ].map((file) => readFileSync(inHome(`.claude/skills/${file}`), "utf8")),
    ).toEqual(["# lore-help 2.4.0\n", "# lore-pr 2.4.0\n", "an example\n"]);
  });

  it("writes installed.json with 2.4.0, feed123, the two skills and the two scripts", async () => {
    await setUp();

    expect(
      JSON.parse(readFileSync(inHome(".lore/installed.json"), "utf8")),
    ).toEqual({
      version: "2.4.0",
      commit: "feed123",
      skills: ["lore-help", "lore-pr"],
      bin: ["lore-mcp", "lore-statusline.sh"],
      digests: {
        "lore-help": expect.stringMatching(/^[0-9a-f]{64}$/),
        "lore-pr": expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
  });

  it("leaves no unfinished .tmp file in ~/.lore or ~/.claude/skills", async () => {
    await setUp();

    const written = [".lore", ".claude/skills"].flatMap((folder) =>
      readdirSync(inHome(folder), { recursive: true, encoding: "utf8" }),
    );

    expect(written.filter((file) => file.endsWith(".tmp"))).toEqual([]);
  });

  it("leaves a skill and a script Lore does not ship where they are", async () => {
    mkdirSync(inHome(".claude/skills/my-own"), { recursive: true });
    mkdirSync(inHome(".lore/bin"), { recursive: true });
    writeFileSync(inHome(".claude/skills/my-own/SKILL.md"), "mine\n");
    writeFileSync(inHome(".lore/bin/my-script.sh"), "mine\n");

    await setUp();

    expect([
      readFileSync(inHome(".claude/skills/my-own/SKILL.md"), "utf8"),
      readFileSync(inHome(".lore/bin/my-script.sh"), "utf8"),
    ]).toEqual(["mine\n", "mine\n"]);
  });

  it("overwrites an edited lore-help and removes a file the release dropped from lore-pr", async () => {
    mkdirSync(inHome(".claude/skills/lore-help"), { recursive: true });
    mkdirSync(inHome(".claude/skills/lore-pr/old"), { recursive: true });
    writeFileSync(inHome(".claude/skills/lore-help/SKILL.md"), "edited\n");
    writeFileSync(inHome(".claude/skills/lore-pr/old/dropped.md"), "2.3.0\n");

    await setUp();

    expect([
      readFileSync(inHome(".claude/skills/lore-help/SKILL.md"), "utf8"),
      existsSync(inHome(".claude/skills/lore-pr/old/dropped.md")),
    ]).toEqual(["# lore-help 2.4.0\n", false]);
  });

  it("stores https://lore-api.example.com as lore.api-url in git config", async () => {
    await setUp();

    expect(laptop.gitConfig("lore.api-url")).toBe(API_URL);
  });

  it("takes the API URL from git config when LORE_API_URL is unset, and asks nobody", async () => {
    await setUp();
    rmSync(inHome(".lore"), { recursive: true });

    expect(await setUp({ LORE_API_URL: "" })).toBe(0);
    expect(laptop.asked).toEqual([]);
    expect(laptop.callsOf("claude").at(-1)).toContain(
      `LORE_API_URL=${API_URL}`,
    );
  });

  it("asks on the terminal when neither holds a URL, and registers the answer without the spaces around it", async () => {
    laptop.context.ask = async () => `  ${API_URL}  `;

    expect(await setUp({})).toBe(0);
    expect(laptop.callsOf("claude").at(-1)).toContain(
      `LORE_API_URL=${API_URL}`,
    );
    expect(laptop.gitConfig("lore.api-url")).toBe(API_URL);
  });

  it("exits 1 naming LORE_API_URL when nobody answers, and installs and registers nothing", async () => {
    expect(await setUp({})).toBe(1);
    expect({ said: laptop.said, asked: laptop.asked }).toEqual({
      said: [
        "[lore] Error: no Lore API URL. Run setup again with LORE_API_URL=<url> set.",
      ],
      asked: ["[lore] Lore API URL (ask the platform team): "],
    });
    expect([
      existsSync(inHome(".lore")),
      existsSync(inHome(".claude")),
      laptop.callsOf("claude"),
    ]).toEqual([false, false, []]);
  });

  it("exits 1 for lore-api.example.com, which has no https://, and stores nothing", async () => {
    expect(await setUp({ LORE_API_URL: "lore-api.example.com" })).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: 'lore-api.example.com' is no Lore API URL. It starts with https://, for example https://lore-api.example.com (http:// only for localhost)",
    ]);
    expect([
      laptop.gitConfig("lore.api-url"),
      existsSync(inHome(".lore")),
    ]).toEqual(["", false]);
  });

  it("exits 1 naming Node.js >= 22 under Node 20.11.0, and installs nothing", async () => {
    laptop.context.nodeVersion = "20.11.0";

    expect(await setUp()).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: Node.js >= 22 is required, found v20.11.0. Install Node.js 22 or newer from https://nodejs.org",
    ]);
    expect([existsSync(inHome(".lore")), laptop.callsOf("claude")]).toEqual([
      false,
      [],
    ]);
  });

  it("runs under Node 24.1.0", async () => {
    laptop.context.nodeVersion = "24.1.0";

    expect(await setUp()).toBe(0);
  });

  it("exits 1 naming claude when it is not on the PATH, and installs nothing", async () => {
    rmSync(join(laptop.bin, "claude"));

    expect(await setUp()).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: 'claude' is required but was not found. Install Claude Code from https://claude.com/claude-code, then run setup again",
    ]);
    expect(existsSync(inHome(".lore"))).toBe(false);
  });

  it("exits 1 naming git when it is not on the PATH", async () => {
    rmSync(join(laptop.bin, "git"));

    expect(await setUp()).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: 'git' is required but was not found. Install git from https://git-scm.com",
    ]);
  });

  it("exits 1 saying Lore is not registered when claude refuses the add", async () => {
    laptop.command("claude", 1);

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      "[lore] Error: 'claude mcp add -s user lore-context' failed, so Lore is not registered. Run 'claude mcp list' to inspect, then run setup again",
    );
  });

  it("registers the npx on the PATH when none sits beside node", async () => {
    rmSync(join(laptop.nodeBin, "npx"));
    laptop.command("npx");

    await setUp();

    expect(laptop.callsOf("claude").at(-1)).toContain(
      `LORE_NPX=${join(laptop.bin, "npx")}`,
    );
  });

  it("exits 1 naming npx when there is none beside node or on the PATH", async () => {
    rmSync(join(laptop.nodeBin, "npx"));

    expect(await setUp()).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: 'npx' is required but was not found. npx ships with Node.js: check your Node.js installation",
    ]);
  });

  it("writes an agent id when the laptop has none", async () => {
    await setUp();

    expect(readFileSync(inHome(".lore/agent-id"), "utf8")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/,
    );
  });

  it("keeps the agent id the laptop has", async () => {
    mkdirSync(inHome(".lore"), { recursive: true });
    writeFileSync(inHome(".lore/agent-id"), "agent-of-2025\n");

    await setUp();

    expect(readFileSync(inHome(".lore/agent-id"), "utf8")).toBe(
      "agent-of-2025\n",
    );
  });

  it("installs lore-vscode.vsix into code and cursor when both are on the PATH", async () => {
    laptop.command("code");
    laptop.command("cursor");

    await setUp();

    const install = [
      "--install-extension",
      join(laptop.context.assets, "lore-vscode.vsix"),
      "--force",
    ];

    expect([laptop.callsOf("code"), laptop.callsOf("cursor")]).toEqual([
      [install],
      [install],
    ]);
    expect(laptop.said).toContain(
      "[lore] vscode: installed into cursor; reload the window to load it",
    );
  });

  it("warns and still exits 0 when codium refuses the extension", async () => {
    laptop.command("codium", 1);

    expect(await setUp()).toBe(0);
    expect(laptop.said).toContain(
      "[lore] Warning: vscode: install into codium failed",
    );
  });

  it("installs no extension under LORE_SKIP_VSCODE=1", async () => {
    laptop.command("code");

    await setUp({ LORE_API_URL: API_URL, LORE_SKIP_VSCODE: "1" });

    expect(laptop.callsOf("code")).toEqual([]);
    expect(laptop.said).toContain(
      "[lore] vscode: skipped (LORE_SKIP_VSCODE=1)",
    );
  });

  it("leaves specify alone when it is on the PATH", async () => {
    laptop.command("pipx");

    await setUp();

    expect(laptop.callsOf("pipx")).toEqual([]);
  });

  it("installs specify-cli with pipx when specify is missing, and does not try uv", async () => {
    rmSync(join(laptop.bin, "specify"));
    laptop.command("pipx");
    laptop.command("uv");

    await setUp();

    expect([laptop.callsOf("pipx"), laptop.callsOf("uv")]).toEqual([
      [["install", "specify-cli"]],
      [],
    ]);
  });

  it("falls to uv and then to pip when pipx and uv fail", async () => {
    rmSync(join(laptop.bin, "specify"));
    laptop.command("pipx", 1);
    laptop.command("uv", 1);
    laptop.command("pip");

    await setUp();

    expect([laptop.callsOf("uv"), laptop.callsOf("pip")]).toEqual([
      [["tool", "install", "specify-cli"]],
      [["install", "--user", "specify-cli"]],
    ]);
    expect(laptop.said.join("\n")).not.toMatch(/specify-cli/);
  });

  it("warns and still exits 0 when no installer of specify-cli is on the PATH", async () => {
    rmSync(join(laptop.bin, "specify"));

    expect(await setUp()).toBe(0);
    expect(laptop.said).toContain(
      "[lore] Warning: could not install specify-cli (try: pipx install specify-cli)",
    );
  });

  it("installs agentdb with the npm beside node, without scripts, when agentdb is missing", async () => {
    rmSync(join(laptop.bin, "agentdb"));

    await setUp();

    expect(laptop.callsOf("npm")).toEqual([
      ["install", "-g", "agentdb", "--ignore-scripts", "--silent"],
    ]);
  });

  it("leaves agentdb alone when it is on the PATH, and skips it when there is no npm", async () => {
    await setUp();
    rmSync(join(laptop.bin, "agentdb"));
    rmSync(join(laptop.nodeBin, "npm"));

    expect(await setUp()).toBe(0);
    expect(laptop.callsOf("npm")).toEqual([]);
  });

  it("ends by telling the developer to restart Claude Code and sign in", async () => {
    await setUp();

    expect(laptop.said).toEqual([
      "[lore] Installed Lore 2.4.0: 2 scripts in ~/.lore/bin, 2 skills in ~/.claude/skills",
      "[lore] MCP server registered for every repository (user scope)",
      '[lore] Hooks and status line merged into ~/.claude/settings.json for team "platform"',
      "[lore] Setup complete. Restart Claude Code, then sign in with the lore_sign_in tool.",
    ]);
  });

  it("exits 1 for http://lore-api.example.com, which would carry the sign-in in plain text", async () => {
    expect(await setUp({ LORE_API_URL: "http://lore-api.example.com" })).toBe(
      1,
    );
    expect(laptop.said).toEqual([
      "[lore] Error: 'http://lore-api.example.com' is no Lore API URL. It starts with https://, for example https://lore-api.example.com (http:// only for localhost)",
    ]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("takes http://localhost:3001 and http://127.0.0.1:3001, a stack on the laptop", async () => {
    expect(await setUp({ LORE_API_URL: "http://localhost:3001" })).toBe(0);
    expect(await setUp({ LORE_API_URL: "http://127.0.0.1:3001" })).toBe(0);
    expect(laptop.gitConfig("lore.api-url")).toBe("http://127.0.0.1:3001");
  });

  it("exits 1 for http://localhost.example.com, which only starts like localhost", async () => {
    expect(await setUp({ LORE_API_URL: "http://localhost.example.com" })).toBe(
      1,
    );
  });

  it("runs ~/.lore/bin/lore-merge-settings.js with the Node that ran setup, for payments, the team in lore.team", async () => {
    laptop.setGitConfig("lore.team", "payments");

    await setUp();

    expect(laptop.callsOf("node")).toEqual([
      [inHome(".lore/bin/lore-merge-settings.js"), "payments"],
    ]);
  });

  it("warns, merges for platform and still exits 0 when git cannot store the team", async () => {
    mkdirSync(inHome(".gitconfig"));

    expect(await setUp()).toBe(0);
    expect(laptop.callsOf("node")).toEqual([
      [inHome(".lore/bin/lore-merge-settings.js"), "platform"],
    ]);
    expect(laptop.said).toContain(
      '[lore] Warning: could not store the team in git config; setup merges for "platform"',
    );
  });

  it("warns and still exits 0 when git cannot store the API URL", async () => {
    mkdirSync(inHome(".gitconfig"));

    expect(await setUp()).toBe(0);
    expect(laptop.said).toContain(
      "[lore] Warning: could not store the API URL in git config; the next setup will ask for it again",
    );
  });

  it("stops an editor that does not answer within the patience, warns, and still exits 0", async () => {
    writeFileSync(join(laptop.bin, "code"), "#!/bin/sh\nexec /bin/sleep 30\n");
    chmodSync(join(laptop.bin, "code"), 0o755);
    laptop.context.patienceMs = 300;

    expect(await setUp()).toBe(0);
    expect(laptop.said).toContain(
      "[lore] Warning: vscode: install into code failed",
    );
  });

  it("exits 1 and leaves no .tmp file when ~/.lore/bin/lore-mcp is a folder it cannot replace", async () => {
    mkdirSync(inHome(".lore/bin/lore-mcp"), { recursive: true });

    expect(await setUp()).toBe(1);
    expect(
      readdirSync(inHome(".lore"), {
        recursive: true,
        encoding: "utf8",
      }).filter((file) => file.endsWith(".tmp")),
    ).toEqual([]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("goes past a dangling link in ~/.claude/skills/lore-pr and leaves it there", async () => {
    mkdirSync(inHome(".claude/skills/lore-pr"), { recursive: true });
    symlinkSync(inHome("nowhere"), inHome(".claude/skills/lore-pr/dangling"));

    expect(await setUp()).toBe(0);
    expect(
      lstatSync(inHome(".claude/skills/lore-pr/dangling")).isSymbolicLink(),
    ).toBe(true);
  });

  it("puts a new file at ~/.lore/bin/lore-mcp instead of writing into the one a hook may be reading", async () => {
    await setUp();

    const before = statSync(inHome(".lore/bin/lore-mcp")).ino;

    await setUp();

    expect(statSync(inHome(".lore/bin/lore-mcp")).ino).not.toBe(before);
  });

  it("installs agentdb with the npm on the PATH when none sits beside node", async () => {
    rmSync(join(laptop.bin, "agentdb"));
    rmSync(join(laptop.nodeBin, "npm"));
    laptop.command("npm");

    expect(await setUp()).toBe(0);
    expect(laptop.callsOf("npm")).toEqual([
      ["install", "-g", "agentdb", "--ignore-scripts", "--silent"],
    ]);
  });

  it("warns and still exits 0 when npm cannot install agentdb", async () => {
    rmSync(join(laptop.bin, "agentdb"));
    rmSync(join(laptop.nodeBin, "npm"));
    laptop.command("npm", 1);

    expect(await setUp()).toBe(0);
    expect(laptop.said).toContain(
      "[lore] Warning: could not install agentdb (try: npm install -g agentdb)",
    );
  });
});
