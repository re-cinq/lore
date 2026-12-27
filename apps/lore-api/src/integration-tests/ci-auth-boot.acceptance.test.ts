import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const OWNER = "ci-auth-boot-it";
const BOOT_GIVE_UP_MS = 8_000;

describe("lore-api boot check against lore.repos.ci_auth_mode (FR-485)", () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432", 10),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
  });

  afterEach(async () => {
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("refuses to start when a lore.repos row holds ci_auth_mode identity and LORE_CI_IDENTITY_TOKENS is false, naming LORE_CI_IDENTITY_TOKENS and the repo", async () => {
    await insertRepo(pool, "identity-repo", "9801001", "identity");
    const result = await bootLoreApi("false");

    expect({
      started: result.started,
      output: result.output,
    }).toEqual({
      started: false,
      output: expect.stringMatching(/LORE_CI_IDENTITY_TOKENS/),
    });
    expect(result.output).toContain(`${OWNER}/identity-repo`);
  });

  it("refuses to start when a lore.repos row holds ci_auth_mode token and LORE_CI_IDENTITY_TOKENS is true, naming LORE_CI_IDENTITY_TOKENS and the repo", async () => {
    await insertRepo(pool, "token-repo", "9801002", "token");
    const result = await bootLoreApi("true");

    expect({
      started: result.started,
      output: result.output,
    }).toEqual({
      started: false,
      output: expect.stringMatching(/LORE_CI_IDENTITY_TOKENS/),
    });
    expect(result.output).toContain(`${OWNER}/token-repo`);
  });

  it("starts and listens when every lore.repos row holds null or matches LORE_CI_IDENTITY_TOKENS", async () => {
    await insertRepo(pool, "null-repo", "9801003", null);
    await insertRepo(pool, "matching-repo", "9801004", "identity");
    const result = await bootLoreApi("true");

    expect(result.started).toBe(true);
  });
});

async function insertRepo(
  pool: pg.Pool,
  name: string,
  githubId: string,
  ciAuthMode: string | null,
): Promise<void> {
  await pool.query(
    "INSERT INTO lore.repos (owner, name, full_name, github_id, owner_id, default_branch, ci_auth_mode) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [OWNER, name, `${OWNER}/${name}`, githubId, "9801000", "main", ciAuthMode],
  );
}

async function bootLoreApi(
  identityTokens: string,
): Promise<{ started: boolean; exitCode: number | null; output: string }> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, "../../../..");
  const tsxBin = path.join(repoRoot, "node_modules/.bin/tsx");
  const entryPath = path.join(repoRoot, "apps/lore-api/src/index.ts");
  const port = await freePort();
  const metricsPort = await freePort();

  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    let output = "";
    const child = spawn(tsxBin, [entryPath], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LORE_DB_HOST: process.env.LORE_DB_HOST || "localhost",
        LORE_DB_PORT: process.env.LORE_DB_PORT || "5432",
        LORE_DB_NAME: process.env.LORE_DB_NAME || "lore",
        LORE_DB_USER: process.env.LORE_DB_USER || "lore",
        LORE_DB_PASSWORD: process.env.LORE_DB_PASSWORD || "test",
        PORT: String(port),
        LORE_METRICS_PORT: String(metricsPort),
        LORE_INGEST_TOKEN: "test-boot-ingest-token",
        LORE_CI_IDENTITY_TOKENS: identityTokens,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        resolve({ started, exitCode: null, output });
      }
    }, BOOT_GIVE_UP_MS);

    const onChunk = (chunk: Buffer) => {
      output += chunk.toString("utf8");

      if (!started && output.includes(`Lore API listening on :${port}`)) {
        started = true;
        child.kill("SIGKILL");
      }
    };

    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ started, exitCode: code, output });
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
