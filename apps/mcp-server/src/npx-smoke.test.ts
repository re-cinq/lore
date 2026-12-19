import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testLaptop, type TestLaptop } from "./setup/test-laptop.js";
import { npmPack } from "./test-pack.js";

const CONTEXT_BLOCK = "## Conventions\n\nSmoke: tests are written first.";
const TOOLS_LIST_ID = 2;
const ASSEMBLE_ID = 3;

interface JsonRpcAnswer {
  jsonrpc: string;
  id?: number;
  result?: {
    serverInfo?: { name: string; version: string };
    tools?: { name: string }[];
    content?: { type: string; text: string }[];
  };
}

interface ApiRequest {
  url: string;
  authorization: string | undefined;
}

function strayLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .filter((line) => !isJsonRpc(line));
}

function isJsonRpc(line: string): boolean {
  try {
    return (JSON.parse(line) as { jsonrpc?: string }).jsonrpc === "2.0";
  } catch {
    return false;
  }
}

function startFakeLoreApi(requests: ApiRequest[]): Promise<Server> {
  const api = createServer((incoming, answer) => {
    const url = incoming.url ?? "";

    requests.push({ url, authorization: incoming.headers.authorization });
    answer.setHeader("content-type", "application/json");

    if (!url.startsWith("/api/context?")) {
      answer.statusCode = 404;
      answer.end("{}");

      return;
    }
    answer.end(
      JSON.stringify({
        text: CONTEXT_BLOCK,
        template: "default",
        sections: [{ header: "Conventions", tokens: 9, truncated: false }],
      }),
    );
  });

  return new Promise((listening) => {
    api.listen(0, "127.0.0.1", () => listening(api));
  });
}

interface Session {
  stdout: string;
  stderr: string;
  answers: Map<number, JsonRpcAnswer>;
}

function sessionWith(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) {
  return new Promise<Session>((finished, failed) => {
    const adapter = spawn(command, args, {
      ...options,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const session: Session = { stdout: "", stderr: "", answers: new Map() };
    const steps = new Map<number, () => void>([
      [
        1,
        () => {
          adapter.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
          );
          adapter.stdin.write(request(TOOLS_LIST_ID, "tools/list", {}));
        },
      ],
      [
        TOOLS_LIST_ID,
        () =>
          adapter.stdin.write(
            request(ASSEMBLE_ID, "tools/call", {
              name: "lore_assemble_context",
              arguments: { query: "how are tests written", repo: "acme/shop" },
            }),
          ),
      ],
      [ASSEMBLE_ID, () => adapter.stdin.end()],
    ]);
    let unread = "";

    adapter.stderr.on("data", (chunk: Buffer) => {
      session.stderr += chunk.toString();
    });
    adapter.stdout.on("data", (chunk: Buffer) => {
      session.stdout += chunk.toString();
      unread += chunk.toString();

      const lines = unread.split("\n");

      unread = lines.pop() ?? "";

      for (const line of lines.filter(isJsonRpc)) {
        const answer = JSON.parse(line) as JsonRpcAnswer;

        session.answers.set(answer.id ?? 0, answer);
        steps.get(answer.id ?? 0)?.();
      }
    });
    adapter.on("error", failed);
    adapter.on("close", () => finished(session));
    adapter.stdin.write(
      request(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "npx-smoke-test", version: "1" },
      }),
    );
  });
}

function request(id: number, method: string, params: object) {
  return `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
}

describe("strayLines", () => {
  it("names 'added 97 packages in 2s' between two JSON-RPC lines", () => {
    const stdout = [
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      "added 97 packages in 2s",
      '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}',
      "",
    ].join("\n");

    expect(strayLines(stdout)).toEqual(["added 97 packages in 2s"]);
  });

  it("names a JSON line that is no JSON-RPC message", () => {
    expect(strayLines('{"level":"info","msg":"started"}\n')).toEqual([
      '{"level":"info","msg":"started"}',
    ]);
  });

  it("names nothing for JSON-RPC lines alone", () => {
    expect(strayLines('{"jsonrpc":"2.0","id":1,"result":{}}\n')).toEqual([]);
  });
});

describe("the packed tarball started with npx", () => {
  const requests: ApiRequest[] = [];
  let sandbox: string;
  let api: Server;
  let session: Session;

  beforeAll(async () => {
    api = await startFakeLoreApi(requests);
    sandbox = mkdtempSync(join(tmpdir(), "lore-npx-smoke-"));

    const packed = join(sandbox, "packed");
    const home = join(sandbox, "home");

    mkdirSync(packed);
    mkdirSync(home);

    const pack = npmPack(["--pack-destination", packed]);

    expect(pack.status, pack.stderr).toBe(0);

    const [tarball] = readdirSync(packed);

    session = await sessionWith(
      "npx",
      ["-y", "--loglevel=error", `./${tarball}`],
      {
        cwd: packed,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          npm_config_cache:
            process.env.npm_config_cache ?? join(homedir(), ".npm"),
          LORE_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
          LORE_INGEST_TOKEN: "smoke-token",
        },
      },
    );
  }, 300_000);

  afterAll(async () => {
    await new Promise((closed) => api.close(closed));
    rmSync(sandbox, { recursive: true, force: true });
  });

  it("answers the MCP initialize as @re-cinq/lore-mcp 0.0.0-dev", () => {
    expect(session.answers.get(1)?.result?.serverInfo).toEqual({
      name: "@re-cinq/lore-mcp",
      version: "0.0.0-dev",
    });
  });

  it("lists lore_assemble_context, lore_search_context and lore_search_memory among its tools", () => {
    const tools = session.answers
      .get(TOOLS_LIST_ID)
      ?.result?.tools?.map((tool) => tool.name);

    expect(tools).toEqual(
      expect.arrayContaining([
        "lore_assemble_context",
        "lore_search_context",
        "lore_search_memory",
      ]),
    );
  });

  it("answers lore_assemble_context with the block lore-api built from the default template", () => {
    const [content] = session.answers.get(ASSEMBLE_ID)?.result?.content ?? [];

    expect(content?.text).toContain(CONTEXT_BLOCK);
  });

  it("asks lore-api for the context of acme/shop with the default template and the bearer token", () => {
    const asked = requests.find((sent) => sent.url.startsWith("/api/context?"));
    const query = new URL(asked?.url ?? "", "http://lore").searchParams;

    expect({
      query: query.get("query"),
      repo: query.get("repo"),
      template: query.get("template"),
      authorization: asked?.authorization,
    }).toEqual({
      query: "how are tests written",
      repo: "acme/shop",
      template: "default",
      authorization: "Bearer smoke-token",
    });
  });

  it("loads the four context templates the package ships", () => {
    expect(session.stderr).toMatch(/Loaded 4 /);
  });

  it("writes nothing to stdout but JSON-RPC", () => {
    expect(session.answers.size).toBe(3);
    expect(strayLines(session.stdout)).toEqual([]);
  });
});

describe("setup run from the packed tarball, then the launcher it registered", () => {
  const LATEST = "@re-cinq/lore-mcp@latest";
  const requests: ApiRequest[] = [];
  let laptop: TestLaptop;
  let api: Server;
  let apiUrl: string;
  let setup: SpawnSyncReturns<string>;
  let registered: { env: Record<string, string>; command: string };
  let session: Session;

  beforeAll(async () => {
    api = await startFakeLoreApi(requests);
    apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    laptop = testLaptop();
    laptop.command("specify");
    laptop.command("agentdb");

    const packed = join(laptop.context.home, "..", "packed");

    mkdirSync(packed);

    const pack = npmPack(["--pack-destination", packed]);

    expect(pack.status, pack.stderr).toBe(0);

    const tarball = join(packed, readdirSync(packed)[0] ?? "");
    const npmCache = process.env.npm_config_cache ?? join(homedir(), ".npm");

    setup = spawnSync(
      "npx",
      ["-y", "--loglevel=error", `--package=${tarball}`, "lore-mcp", "setup"],
      {
        cwd: packed,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: `${laptop.bin}:${process.env.PATH ?? ""}`,
          HOME: laptop.context.home,
          npm_config_cache: npmCache,
          LORE_API_URL: apiUrl,
          LORE_SKIP_VSCODE: "1",
        },
      },
    );
    registered = registrationOf(
      laptop.callsOf("claude").find((call) => call[1] === "add") ?? [],
    );
    const npxResolvingLatestToTarball = join(packed, "npx");

    writeFileSync(
      npxResolvingLatestToTarball,
      [
        "#!/bin/bash",
        'args=(); for arg in "$@"; do',
        `  if [ "$arg" = "${LATEST}" ]; then args+=("--package=${tarball}" lore-mcp); else args+=("$arg"); fi`,
        "done",
        `exec "${registered.env.LORE_NPX ?? "npx"}" "\${args[@]}"`,
        "",
      ].join("\n"),
    );
    chmodSync(npxResolvingLatestToTarball, 0o755);

    session = await sessionWith(registered.command, [], {
      cwd: laptop.context.home,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: laptop.context.home,
        npm_config_cache: npmCache,
        ...registered.env,
        LORE_NPX: npxResolvingLatestToTarball,
        LORE_INGEST_TOKEN: "smoke-token",
      },
    });
  }, 300_000);

  afterAll(async () => {
    await new Promise((closed) => api.close(closed));
    laptop.remove();
  });

  it("exits 0 and registers lore-context with the launcher it wrote and the API URL it was given", () => {
    expect(setup.status, setup.stderr).toBe(0);
    expect({
      command: registered.command,
      launcherExists: existsSync(registered.command),
      apiUrl: registered.env.LORE_API_URL,
    }).toEqual({
      command: join(laptop.context.home, ".lore/bin/lore-mcp"),
      launcherExists: true,
      apiUrl,
    });
  });

  it("answers the MCP initialize through the registered launcher and serves lore_assemble_context from lore-api", () => {
    expect(connectionOf(session)).toEqual({
      serverInfo: { name: "@re-cinq/lore-mcp", version: "0.0.0-dev" },
      context: true,
      stray: [],
    });
  });
});

function registrationOf(call: string[]): {
  env: Record<string, string>;
  command: string;
} {
  const separator = call.indexOf("--");
  const options = call.slice(0, separator);
  const env = Object.fromEntries(
    options
      .filter((_, index) => options[index - 1] === "-e")
      .map((pair) => [
        pair.slice(0, pair.indexOf("=")),
        pair.slice(pair.indexOf("=") + 1),
      ]),
  );

  return { env, command: call[separator + 1] ?? "" };
}

function connectionOf(session: Session) {
  return {
    serverInfo: session.answers.get(1)?.result?.serverInfo,
    context: assembledText(session).includes(CONTEXT_BLOCK),
    stray: strayLines(session.stdout),
  };
}

function assembledText(session: Session): string {
  const [content] = session.answers.get(ASSEMBLE_ID)?.result?.content ?? [];

  return content?.text ?? "";
}
