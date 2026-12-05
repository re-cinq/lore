import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSetup } from "./setup.js";
import { testLaptop, type TestLaptop } from "./test-laptop.js";

const FROM_CHECKOUT = {
  type: "stdio",
  command: "node",
  args: ["/home/dev/.re-cinq/lore/apps/mcp-server/dist/index.js"],
  env: { LORE_API_URL: "https://lore-api.example.com", CONTEXT_PATH: "/x y" },
};
const AT_LOCAL_SCOPE = {
  type: "stdio",
  command: "node",
  args: ["/home/dev/lore/apps/mcp-server/dist/index.js"],
  env: {},
};
const ADD_FAILED =
  "[lore] Error: 'claude mcp add -s user lore-context' failed (exit 1)";

describe("setup when claude refuses the registration", () => {
  let laptop: TestLaptop;

  function setUp() {
    return runSetup(laptop.context);
  }

  function inHome(path: string): string {
    return join(laptop.context.home, path);
  }

  function restores(): string[][] {
    return laptop.callsOf("claude").filter((call) => call[1] === "add-json");
  }

  function seedClaudeConfig(config: object, folder = laptop.context.home) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, ".claude.json"), JSON.stringify(config));
  }

  beforeEach(() => {
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");
    laptop.context.env.LORE_API_URL = "https://lore-api.example.com";
    laptop.commandFailingOn("claude", "add");
  });

  afterEach(() => laptop.remove());

  it("registers the user-scope lore-context again as ~/.claude.json held it, and exits 1 saying so", async () => {
    seedClaudeConfig({ mcpServers: { "lore-context": FROM_CHECKOUT } });

    expect(await setUp()).toBe(1);
    expect(restores()).toEqual([
      ["mcp", "add-json", "-s", "user", "lore-context", "-"],
    ]);
    expect(laptop.stdinOf("claude").map((json) => JSON.parse(json))).toEqual([
      FROM_CHECKOUT,
    ]);
  });

  it("ends with one error line naming the cause and that the old registration is back", async () => {
    seedClaudeConfig({ mcpServers: { "lore-context": FROM_CHECKOUT } });
    await setUp();

    expect(laptop.said.filter((line) => line.includes("Error"))).toEqual([
      `${ADD_FAILED}. Lore is registered again as setup found it. Run 'claude mcp list' to inspect, then run setup again`,
    ]);
    expect(laptop.said.at(-1)).toContain("Error");
  });

  it("registers the local-scope lore-context of the folder setup was started in again", async () => {
    seedClaudeConfig({
      projects: {
        "/home/dev/elsewhere": {
          mcpServers: { "lore-context": FROM_CHECKOUT },
        },
        [laptop.context.cwd]: {
          mcpServers: { "lore-context": AT_LOCAL_SCOPE },
        },
      },
    });

    expect(await setUp()).toBe(1);
    expect(restores()).toEqual([
      ["mcp", "add-json", "-s", "local", "lore-context", "-"],
    ]);
    expect(laptop.stdinOf("claude").map((json) => JSON.parse(json))).toEqual([
      AT_LOCAL_SCOPE,
    ]);
  });

  it("registers both again on a laptop that held lore-context at user and at local scope", async () => {
    seedClaudeConfig({
      mcpServers: { "lore-context": FROM_CHECKOUT, other: AT_LOCAL_SCOPE },
      projects: {
        [laptop.context.cwd]: {
          mcpServers: { "lore-context": AT_LOCAL_SCOPE },
        },
      },
    });

    expect(await setUp()).toBe(1);
    expect(laptop.stdinOf("claude").map((json) => JSON.parse(json))).toEqual([
      FROM_CHECKOUT,
      AT_LOCAL_SCOPE,
    ]);
  });

  it("registers nothing again on a laptop with no ~/.claude.json, and says there was nothing to put back", async () => {
    expect(await setUp()).toBe(1);
    expect(restores()).toEqual([]);
    expect(laptop.said.at(-1)).toBe(
      `${ADD_FAILED}. The laptop held no registration to put back. Run 'claude mcp list' to inspect, then run setup again`,
    );
  });

  it("reads a ~/.claude.json that is not JSON as holding no registration", async () => {
    writeFileSync(inHome(".claude.json"), "{ not json");

    expect(await setUp()).toBe(1);
    expect(restores()).toEqual([]);
  });

  it("reads the registration from CLAUDE_CONFIG_DIR/.claude.json when that variable is set", async () => {
    const configFolder = join(laptop.context.cwd, "claude-config");

    laptop.context.env.CLAUDE_CONFIG_DIR = configFolder;
    seedClaudeConfig(
      { mcpServers: { "lore-context": FROM_CHECKOUT } },
      configFolder,
    );

    expect(await setUp()).toBe(1);
    expect(laptop.stdinOf("claude").map((json) => JSON.parse(json))).toEqual([
      FROM_CHECKOUT,
    ]);
  });

  it("says Lore is registered nowhere when claude refuses to put the old registration back too", async () => {
    seedClaudeConfig({ mcpServers: { "lore-context": FROM_CHECKOUT } });
    laptop.command("claude", 1);

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      `${ADD_FAILED}, and putting the old registration back failed too (exit 1), so Lore is registered nowhere. Run 'claude mcp list' to inspect, then run setup again`,
    );
  });

  it("reads the registration before claude removes it from ~/.claude.json", async () => {
    seedClaudeConfig({ mcpServers: { "lore-context": FROM_CHECKOUT } });
    laptop.script("claude", [
      '[ "$2" = remove ] && : > "$HOME/.claude.json"',
      '[ "$2" = add-json ] && { IFS= read -r json; printf "%s" "$json" > "$HOME/restored.json"; }',
      '[ "$2" = add ] && exit 1',
      "exit 0",
    ]);

    expect(await setUp()).toBe(1);
    expect(JSON.parse(readFileSync(inHome("restored.json"), "utf8"))).toEqual(
      FROM_CHECKOUT,
    );
  });

  it.each(["null", '{"mcpServers":null,"projects":null}', '{"projects":[]}'])(
    "reads a ~/.claude.json holding %s as holding no registration",
    async (content) => {
      writeFileSync(inHome(".claude.json"), content);

      expect(await setUp()).toBe(1);
      expect(restores()).toEqual([]);
      expect(laptop.said.at(-1)).toContain(
        "The laptop held no registration to put back",
      );
    },
  );

  it("says Lore is back at user scope only when claude refuses the local-scope registration", async () => {
    seedClaudeConfig({
      mcpServers: { "lore-context": FROM_CHECKOUT },
      projects: {
        [laptop.context.cwd]: {
          mcpServers: { "lore-context": AT_LOCAL_SCOPE },
        },
      },
    });
    laptop.script("claude", [
      '[ "$2" = add ] && exit 1',
      '[ "$2" = add-json ] && [ "$4" = local ] && exit 1',
      "exit 0",
    ]);

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      `${ADD_FAILED}, and putting the old registration back failed too (exit 1), so Lore is back at user scope only. Run 'claude mcp list' to inspect, then run setup again`,
    );
  });

  it("names what claude answered, not a broken pipe, when claude refuses a registration without reading it", async () => {
    seedClaudeConfig({
      mcpServers: {
        "lore-context": {
          ...FROM_CHECKOUT,
          env: { PADDING: "x".repeat(1_000_000) },
        },
      },
    });
    laptop.script("claude", [
      '[ "$2" = add ] && exit 1',
      '[ "$2" = add-json ] && echo "no such scope" >&2 && exit 1',
      "exit 0",
    ]);

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      `${ADD_FAILED}, and putting the old registration back failed too (no such scope), so Lore is registered nowhere. Run 'claude mcp list' to inspect, then run setup again`,
    );
  });

  it("names the signal when claude is killed while it registers", async () => {
    laptop.script("claude", ['[ "$2" = add ] && kill -9 $$', "exit 0"]);

    expect(await setUp()).toBe(1);
    expect(laptop.said.at(-1)).toBe(
      "[lore] Error: 'claude mcp add -s user lore-context' failed (stopped by SIGKILL). The laptop held no registration to put back. Run 'claude mcp list' to inspect, then run setup again",
    );
  });

  it("runs claude in the folder setup was started in, where its local scope applies", async () => {
    laptop.script("claude", [": > ran-here", "exit 0"]);

    expect(await setUp()).toBe(0);
    expect(existsSync(join(laptop.context.cwd, "ran-here"))).toBe(true);
  });

  it("puts nothing back when claude takes the new registration", async () => {
    seedClaudeConfig({ mcpServers: { "lore-context": FROM_CHECKOUT } });
    laptop.command("claude");

    expect(await setUp()).toBe(0);
    expect(restores()).toEqual([]);
  });
});
