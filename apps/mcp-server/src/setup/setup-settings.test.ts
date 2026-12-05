import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSetup } from "./setup.js";
import { testLaptop, type TestLaptop } from "./test-laptop.js";

const MERGE_SCRIPT = resolve(
  import.meta.dirname,
  "../../../../scripts/lore-merge-settings.js",
);
const OLD_SCRIPTS = "~/.re-cinq/lore/scripts";
const OLD_SETTINGS = {
  hooks: {
    SessionStart: [
      {
        matcher: "",
        hooks: [
          {
            type: "command",
            command: `node ${OLD_SCRIPTS}/lore-merge-settings.js 2>/dev/null; node ${OLD_SCRIPTS}/lore-version-check.mjs 2>/dev/null; echo '[lore] Context and task state synced'`,
          },
        ],
      },
      {
        matcher: "",
        hooks: [
          {
            type: "command",
            command: `bash ${OLD_SCRIPTS}/lore-status-cache.sh 2>/dev/null &`,
          },
        ],
      },
    ],
  },
  statusLine: {
    type: "command",
    command: "/home/dev/.re-cinq/lore/scripts/lore-statusline.sh",
  },
};

interface Settings {
  hooks: Record<string, { hooks: { command: string }[] }[]>;
  statusLine: { command: string };
}

function filesIn(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [relative(folder, file), readFileSync(file, "utf8")]),
  );
}

describe("setup and the Claude Code settings", () => {
  let laptop: TestLaptop;

  function setUp() {
    return runSetup(laptop.context);
  }

  function inHome(path: string): string {
    return join(laptop.context.home, path);
  }

  function settings(): Settings {
    return JSON.parse(
      readFileSync(inHome(".claude/settings.json"), "utf8"),
    ) as Settings;
  }

  function sessionStartCommands(): string[] {
    return settings().hooks.SessionStart.flatMap((entry) =>
      entry.hooks.map((hook) => hook.command),
    );
  }

  function seedOlderInstall() {
    mkdirSync(inHome(".re-cinq/lore/scripts"), { recursive: true });
    writeFileSync(
      inHome(".re-cinq/lore/scripts/lore-status-cache.sh"),
      "old\n",
    );
    mkdirSync(inHome(".claude"), { recursive: true });
    writeFileSync(
      inHome(".claude/settings.json"),
      JSON.stringify(OLD_SETTINGS, null, 2),
    );
  }

  beforeEach(() => {
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");
    laptop.context.env.LORE_API_URL = "https://lore-api.example.com";
    laptop.context.env.LORE_SKIP_VSCODE = "1";
    laptop.context.nodePath = process.execPath;
    cpSync(
      MERGE_SCRIPT,
      join(laptop.context.assets, "bin/lore-merge-settings.js"),
    );
  });

  afterEach(() => laptop.remove());

  it("writes the session-start sync, the status cache and the status line of ~/.lore/bin on a laptop with no settings", async () => {
    expect(await setUp()).toBe(0);
    expect(sessionStartCommands()).toEqual([
      "node ~/.lore/bin/lore-merge-settings.js 2>/dev/null; node ~/.lore/bin/lore-version-check.mjs 2>/dev/null; echo '[lore] Context and task state synced'",
      "bash ~/.lore/bin/lore-status-cache.sh 2>/dev/null &",
    ]);
    expect(settings().statusLine.command).toBe(
      join(realpathSync(inHome(".lore/bin")), "lore-statusline.sh"),
    );
  });

  it("points an older install's three commands under ~/.re-cinq/lore at ~/.lore/bin, each listed once", async () => {
    seedOlderInstall();

    expect(await setUp()).toBe(0);
    expect(sessionStartCommands()).toEqual([
      "node ~/.lore/bin/lore-merge-settings.js 2>/dev/null; node ~/.lore/bin/lore-version-check.mjs 2>/dev/null; echo '[lore] Context and task state synced'",
      "bash ~/.lore/bin/lore-status-cache.sh 2>/dev/null &",
    ]);
    expect(settings().statusLine.command).toBe(
      join(realpathSync(inHome(".lore/bin")), "lore-statusline.sh"),
    );
  });

  it("leaves every file under ~/.re-cinq/lore as it was", async () => {
    seedOlderInstall();
    const before = filesIn(inHome(".re-cinq"));

    expect(await setUp()).toBe(0);
    expect(filesIn(inHome(".re-cinq"))).toEqual(before);
  });

  it("changes no file of the home on a second run", async () => {
    seedOlderInstall();
    await setUp();
    const afterFirst = filesIn(laptop.context.home);

    expect(await setUp()).toBe(0);
    expect(filesIn(laptop.context.home)).toEqual(afterFirst);
  });

  it("merges for the team git holds in lore.team, and stores platform when it holds none", async () => {
    await setUp();
    const stored = laptop.gitConfig("lore.team");

    laptop.setGitConfig("lore.team", "payments");
    await setUp();

    expect([stored, laptop.gitConfig("lore.team")]).toEqual([
      "platform",
      "payments",
    ]);
    expect(laptop.said).toContain(
      '[lore] Hooks and status line merged into ~/.claude/settings.json for team "payments"',
    );
  });

  it("exits 1 with the merge script's own words when it fails with 'settings.json is not JSON'", async () => {
    writeFileSync(
      join(laptop.context.assets, "bin/lore-merge-settings.js"),
      "console.error('settings.json is not JSON');\nprocess.exit(3);\n",
    );

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      "[lore] Error: ~/.lore/bin/lore-merge-settings.js failed (settings.json is not JSON), so ~/.claude/settings.json was not updated. Fix that, then run setup again",
    );
  });

  it("exits 1 naming exit 3 when the merge script fails without a word", async () => {
    writeFileSync(
      join(laptop.context.assets, "bin/lore-merge-settings.js"),
      "process.exit(3);\n",
    );

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toContain("failed (exit 3), so");
  });

  it("stops a merge script that does not answer within the patience and exits 1 naming the timeout", async () => {
    writeFileSync(
      join(laptop.context.assets, "bin/lore-merge-settings.js"),
      "setTimeout(() => {}, 30_000);\n",
    );
    laptop.context.patienceMs = 300;

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toContain("failed (spawnSync");
    expect(laptop.said.at(-1)).toContain("ETIMEDOUT), so");
  });
});
