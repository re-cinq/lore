import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSetup } from "./setup.js";
import { testLaptop, type TestLaptop } from "./test-laptop.js";

const API_URL = "https://lore-api.example.com";

describe("setup --local", () => {
  let laptop: TestLaptop;
  let checkout: string;

  function setUp(...args: string[]) {
    laptop.context.args = args;

    return runSetup(laptop.context);
  }

  function registration(): string[] | undefined {
    return laptop.callsOf("claude").find((call) => call[1] === "add");
  }

  beforeEach(() => {
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");
    laptop.context.env.LORE_API_URL = API_URL;
    checkout = join(laptop.context.cwd, "lore");
    mkdirSync(join(checkout, "apps/mcp-server/dist"), { recursive: true });
    writeFileSync(join(checkout, "apps/mcp-server/dist/index.js"), "");
  });

  afterEach(() => laptop.remove());

  it("registers node with the checkout's apps/mcp-server/dist/index.js in place of the launcher", async () => {
    expect(await setUp("--local", checkout)).toBe(0);
    expect(registration()).toEqual([
      "mcp",
      "add",
      "-s",
      "user",
      "lore-context",
      "-e",
      `LORE_API_URL=${API_URL}`,
      "--",
      join(laptop.nodeBin, "node"),
      join(checkout, "apps/mcp-server/dist/index.js"),
    ]);
  });

  it("reads the relative checkout ./lore from the folder setup was started in", async () => {
    expect(await setUp("--local", "./lore")).toBe(0);
    expect(registration()?.at(-1)).toBe(
      join(checkout, "apps/mcp-server/dist/index.js"),
    );
  });

  it("says the server runs from the checkout, and still installs the scripts and skills and merges the hooks", async () => {
    await setUp("--local", checkout);

    expect(laptop.said).toContain(
      `[lore] MCP server registered from the checkout ${checkout} for every repository (user scope)`,
    );
    expect(existsSync(join(laptop.context.home, ".lore/installed.json"))).toBe(
      true,
    );
    expect(laptop.callsOf("node")).toEqual([
      [
        join(laptop.context.home, ".lore/bin/lore-merge-settings.js"),
        "platform",
      ],
    ]);
  });

  it("exits 1 naming the bundle command when the checkout has no dist/index.js, and registers nothing", async () => {
    const unbuilt = join(laptop.context.cwd, "unbuilt");

    mkdirSync(unbuilt);

    expect(await setUp("--local", unbuilt)).toBe(1);
    expect(laptop.said).toEqual([
      `[lore] Error: ${unbuilt}/apps/mcp-server/dist/index.js does not exist. Run 'npm run bundle -w @re-cinq/lore-mcp' in the checkout, then run setup again`,
    ]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("exits 1 asking for the checkout when --local has no path", async () => {
    expect(await setUp("--local")).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: --local needs the path of a Lore checkout: setup --local <checkout>",
    ]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("exits 1 for --locl, an option setup does not have, and registers nothing", async () => {
    expect(await setUp("--locl", checkout)).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: unknown option --locl. Usage: setup [--local <checkout>]",
    ]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("exits 1 for --locl after the checkout, and registers nothing", async () => {
    expect(await setUp("--local", checkout, "--locl")).toBe(1);
    expect(laptop.said).toEqual([
      "[lore] Error: unknown option --locl. Usage: setup [--local <checkout>]",
    ]);
    expect(laptop.callsOf("claude")).toEqual([]);
  });

  it("registers the launcher when setup has no option", async () => {
    expect(await setUp()).toBe(0);
    expect(registration()?.at(-1)).toBe(
      join(laptop.context.home, ".lore/bin/lore-mcp"),
    );
  });
});
