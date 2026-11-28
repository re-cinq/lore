import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FLOOR_URL = "http://floor.test";
const FLOOR_TOKEN = "floor-service-token";

describe("stations boot check for LORE_API_URL", () => {
  it("refuses to start with a single log line naming LORE_API_URL when a floor is configured and LORE_API_URL is empty", async () => {
    const result = await bootStations({
      FLOOR_API_URL: FLOOR_URL,
      FLOOR_SERVICE_TOKEN: FLOOR_TOKEN,
      LORE_API_URL: "",
    });
    const linesNamingVar = result.output
      .split(String.fromCharCode(10))
      .filter((line) => line.includes("LORE_API_URL"));

    expect({
      exitCode: result.exitCode,
      linesNamingVar: linesNamingVar.length,
      reachedDbBeforeCheck: result.reachedDbBeforeCheck,
    }).toEqual({
      exitCode: 1,
      linesNamingVar: 1,
      reachedDbBeforeCheck: false,
    });
  }, 30_000);
});

async function bootStations(extraEnv: Record<string, string>): Promise<{
  exitCode: number | null;
  output: string;
  reachedDbBeforeCheck: boolean;
}> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, "../../..");
  const stationsRoot = path.join(repoRoot, "apps/stations");
  const entryPath = path.join(stationsRoot, "src/index.ts");
  const port = await freePort();
  const metricsPort = await freePort();
  const script = [
    'import { createServer } from "vite";',
    'import { workspaceSourceAliases } from "./tools/vitest/workspace-source.ts";',
    "const server = await createServer({",
    `  root: ${JSON.stringify(stationsRoot)},`,
    "  server: { middlewareMode: true },",
    '  appType: "custom",',
    "  optimizeDeps: { noDiscovery: true },",
    "  resolve: { alias: workspaceSourceAliases() },",
    "});",
    `await server.ssrLoadModule(${JSON.stringify(entryPath)});`,
  ].join(String.fromCharCode(10));

  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: repoRoot,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PORT: String(port),
          LORE_METRICS_PORT: String(metricsPort),
          LORE_DB_HOST: "127.0.0.1",
          LORE_DB_PORT: "5432",
          LORE_DB_NAME: "lore",
          LORE_DB_USER: "lore",
          LORE_DB_PASSWORD: "lore",
          LORE_INGEST_TOKEN: "test-ingest-token",
          GITHUB_APP_ID: "1",
          GITHUB_APP_PRIVATE_KEY: "test-key",
          GITHUB_APP_INSTALLATION_ID: "1",
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        resolve({
          exitCode: null,
          output,
          reachedDbBeforeCheck: output.includes("ECONNREFUSED"),
        });
      }
    }, 20_000);

    const onChunk = (chunk: Buffer) => {
      output += chunk.toString("utf8");

      if (!settled && output.includes("ECONNREFUSED")) {
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve({ exitCode: null, output, reachedDbBeforeCheck: true });
      }
    };

    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: code,
          output,
          reachedDbBeforeCheck: output.includes("ECONNREFUSED"),
        });
      }
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();

      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("no ephemeral port")));

        return;
      }

      const port = addr.port;

      server.close(() => resolve(port));
    });
  });
}
