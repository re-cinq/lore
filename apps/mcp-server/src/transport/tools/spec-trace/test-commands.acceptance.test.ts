import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { Llm } from "@re-cinq/lore-shared/llm/llm.js";
import { NoLlmProvider } from "@re-cinq/lore-shared/llm/no-llm-provider.js";
import { resetRepoCache } from "@re-cinq/lore-server-core/features/repo/repo-detect.js";
import { loadTestCommandManifests } from "../../../work/spec-trace/spec-trace-tools.js";
import { toolHandlers } from "../shared/tool-test-helpers.js";
import { registerListTestsTool } from "./list-tests.local.js";
import { registerRunTestTool } from "./run-test.local.js";

describe("test-command manifest settings precedence and polyglot execution", () => {
  let cleanupTasks: (() => Promise<void> | void)[] = [];

  beforeEach(() => {
    resetRepoCache();
    vi.stubEnv("LORE_CACHE_ENABLED", "false");
  });

  afterEach(async () => {
    for (const cleanupTask of cleanupTasks.reverse()) {
      await cleanupTask();
    }

    cleanupTasks = [];
    resetRepoCache();
    vi.unstubAllEnvs();
  });

  it("prefers lore.repos.settings.test_commands over .lore/test-commands.yml in lore_list_tests and lore_run_test", async () => {
    const checkout = createTestRepo({
      manifest: {
        list: nodePrintJsonCmd([
          {
            id: "file.test.ts::fromFile",
            name: "fromFile",
            file: "file.test.ts",
          },
        ]),
        run: nodePrintJsonCmd({ passed: false, covered: [] }),
        coverage_format: "json",
      },
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const api = await startRepoSettingsApi({
      list: nodePrintJsonCmd([
        {
          id: "settings.test.ts::fromSettings",
          name: "fromSettings",
          file: "settings.test.ts",
        },
      ]),
      run: nodePrintJsonCmd({
        passed: true,
        covered: [{ file: "src/from-settings.ts", startLine: 1, endLine: 2 }],
      }),
      coverage_format: "json",
    });

    cleanupTasks.push(api.close);
    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");

    const listed = (await listTool()({})).content[0].text;

    expect(listed).toBe(
      JSON.stringify({
        results: [
          {
            id: "settings.test.ts::fromSettings",
            name: "fromSettings",
            file: "settings.test.ts",
          },
        ],
      }),
    );

    const ran = (
      await runTool()({ selector: "settings.test.ts::fromSettings" })
    ).content[0].text;

    expect(ran).toBe(
      JSON.stringify({
        passed: true,
        covered: [{ file: "src/from-settings.ts", startLine: 1, endLine: 2 }],
      }),
    );
  });

  it("refuses on the shared server, without running them, commands that lore.repos.settings.test_commands declares", async () => {
    const checkout = createTestRepo({
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const marker = join(checkout.root, "ran.txt");
    const touch = `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, "/")}','x')"`;
    const api = await startRepoSettingsApi({
      list: touch,
      run: `${touch} {selector}`,
      coverage_format: "json",
    });

    cleanupTasks.push(api.close);
    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");
    vi.stubEnv("LORE_DB_HOST", "lore-db");

    const refusal =
      "Test commands run only in a trusted sandbox — run in CI or locally.";

    expect((await listTool()({})).content[0].text).toBe(refusal);
    expect(
      (await runTool()({ selector: "settings.test.ts::fromSettings" }))
        .content[0].text,
    ).toBe(refusal);
    expect(existsSync(marker)).toBe(false);
  });

  it("never runs test_commands carried in a refused (401) settings answer, and falls back to .lore/test-commands.yml", async () => {
    const checkout = createTestRepo({
      manifest: fileManifestFixture(),
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const marker = join(checkout.root, "ran.txt");
    const touch = `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, "/")}','x')"`;
    const api = await startRawRepoApi(
      401,
      JSON.stringify({
        full_name: "acme/widgets",
        settings: {
          test_commands: {
            list: touch,
            run: `${touch} {selector}`,
            coverage_format: "json",
          },
        },
      }),
    );

    cleanupTasks.push(api.close);
    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "made-up-token");

    expect((await listTool()({})).content[0].text).toBe(FILE_LISTED);
    expect(
      (await runTool()({ selector: "file.test.ts::fromFile" })).content[0].text,
    ).toBe(FILE_RAN);
    expect(existsSync(marker)).toBe(false);
  });

  it("never runs test_commands carried in a 404 error body, and falls back to .lore/test-commands.yml", async () => {
    const checkout = createTestRepo({
      manifest: fileManifestFixture(),
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const marker = join(checkout.root, "ran.txt");
    const touch = `node -e "require('fs').writeFileSync('${marker.replace(/\\/g, "/")}','x')"`;
    const api = await startRawRepoApi(
      404,
      JSON.stringify({
        settings: {
          test_commands: {
            list: touch,
            run: `${touch} {selector}`,
            coverage_format: "json",
          },
        },
      }),
    );

    cleanupTasks.push(api.close);
    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");

    expect((await listTool()({})).content[0].text).toBe(FILE_LISTED);
    expect(
      (await runTool()({ selector: "file.test.ts::fromFile" })).content[0].text,
    ).toBe(FILE_RAN);
    expect(existsSync(marker)).toBe(false);
  });

  it("falls back to .lore/test-commands.yml when the settings answer is 200 but not JSON", async () => {
    const checkout = createTestRepo({
      manifest: fileManifestFixture(),
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const api = await startRawRepoApi(200, "not json");

    cleanupTasks.push(api.close);
    vi.stubEnv("LORE_API_URL", api.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");

    const [listed, ran] = await Promise.all([
      listTool()({}),
      runTool()({ selector: "file.test.ts::fromFile" }),
    ]);

    expect(listed.content[0].text).toBe(FILE_LISTED);
    expect(ran.content[0].text).toBe(FILE_RAN);
  });

  it("lists descriptors across all polyglot manifest entries", async () => {
    const checkout = createTestRepo({ manifest: polyglotManifestFixture() });

    cleanupTasks.push(checkout.leave);
    mkdirSync(join(checkout.root, "pkg-a"), { recursive: true });
    mkdirSync(join(checkout.root, "pkg-b"), { recursive: true });

    const listed = (await listTool()({})).content[0].text;

    expect(listed).toBe(
      JSON.stringify({
        results: [
          {
            id: "pkg-a/a.test.ts::testA",
            name: "testA",
            file: "pkg-a/a.test.ts",
          },
          {
            id: "pkg-b/b.test.ts::testB",
            name: "testB",
            file: "pkg-b/b.test.ts",
          },
        ],
      }),
    );
  });

  it("lists only the entries that declare a list command in a polyglot manifest", async () => {
    const [first, second] = polyglotManifestFixture();
    const checkout = createTestRepo({
      manifest: [{ ...first, list: undefined }, second],
    });

    cleanupTasks.push(checkout.leave);
    mkdirSync(join(checkout.root, "pkg-a"), { recursive: true });
    mkdirSync(join(checkout.root, "pkg-b"), { recursive: true });

    const listed = (await listTool()({})).content[0].text;

    expect(listed).toBe(
      JSON.stringify({
        results: [
          {
            id: "pkg-b/b.test.ts::testB",
            name: "testB",
            file: "pkg-b/b.test.ts",
          },
        ],
      }),
    );
  });

  it("selects and executes the matching polyglot manifest entry in its per-entry cwd", async () => {
    const checkout = createTestRepo({ manifest: polyglotManifestFixture() });

    cleanupTasks.push(checkout.leave);
    mkdirSync(join(checkout.root, "pkg-a"), { recursive: true });
    mkdirSync(join(checkout.root, "pkg-b"), { recursive: true });

    const ran = (await runTool()({ selector: "pkg-b/b.test.ts::testB" }))
      .content[0].text;

    expect(ran).toBe(
      JSON.stringify({
        passed: true,
        covered: [{ file: "pkg-b/b.ts", startLine: 1, endLine: 3 }],
      }),
    );
  });

  it("runs a selector that no polyglot entry's cwd claims on the first manifest entry", async () => {
    const checkout = createTestRepo({
      manifest: [
        {
          cwd: "pkg-a",
          list: nodePrintJsonCmd([]),
          run: nodePrintJsonCmd({
            passed: true,
            covered: [{ file: "pkg-a/a.ts", startLine: 1, endLine: 3 }],
          }),
          coverage_format: "json",
        },
        {
          cwd: "pkg-b",
          list: nodePrintJsonCmd([]),
          run: nodePrintJsonCmd({
            passed: false,
            covered: [{ file: "pkg-b/b.ts", startLine: 1, endLine: 3 }],
          }),
          coverage_format: "json",
        },
      ],
    });

    cleanupTasks.push(checkout.leave);
    mkdirSync(join(checkout.root, "pkg-a"), { recursive: true });
    mkdirSync(join(checkout.root, "pkg-b"), { recursive: true });

    const ran = (await runTool()({ selector: "unowned.test.ts::t" })).content[0]
      .text;

    expect(ran).toBe(
      JSON.stringify({
        passed: true,
        covered: [{ file: "pkg-a/a.ts", startLine: 1, endLine: 3 }],
      }),
    );
  });

  it("falls back to .lore/test-commands.yml when the settings request fails, and returns null when neither declares a manifest", async () => {
    const emptyRepo = createTestRepo({});
    const emptyManifests = await loadTestCommandManifests(emptyRepo.root);

    emptyRepo.leave();
    expect(emptyManifests).toBeNull();

    const checkout = createTestRepo({
      manifest: fileManifestFixture(),
      remote: "https://github.com/acme/widgets.git",
    });

    cleanupTasks.push(checkout.leave);

    const closedApi = await startRawRepoApi(200, "{}");

    await closedApi.close();
    vi.stubEnv("LORE_API_URL", closedApi.url);
    vi.stubEnv("LORE_INGEST_TOKEN", "test-token");

    const listed = await listTool()({});
    const ran = await runTool()({ selector: "file.test.ts::fromFile" });

    expect(listed.content[0].text).toBe(FILE_LISTED);
    expect(ran.content[0].text).toBe(FILE_RAN);
  });

  it("executes polyglot manifest resolution, listing, and run deterministically with NoLlmProvider active", async () => {
    const noLlm = new NoLlmProvider();

    vi.spyOn(noLlm, "complete");
    vi.spyOn(noLlm, "completeWithTool");
    Llm.setInstance(noLlm);
    vi.stubEnv("ANTHROPIC_API_KEY", "");

    const checkout = createTestRepo({ manifest: polyglotManifestFixture() });

    cleanupTasks.push(checkout.leave);
    mkdirSync(join(checkout.root, "pkg-a"), { recursive: true });
    mkdirSync(join(checkout.root, "pkg-b"), { recursive: true });

    const firstList = (await listTool()({})).content[0].text;
    const secondList = (await listTool()({})).content[0].text;
    const firstRun = (await runTool()({ selector: "pkg-b/b.test.ts::testB" }))
      .content[0].text;
    const secondRun = (await runTool()({ selector: "pkg-b/b.test.ts::testB" }))
      .content[0].text;

    expect([
      Llm.instance.vendor,
      vi.mocked(noLlm.complete).mock.calls.length,
      vi.mocked(noLlm.completeWithTool).mock.calls.length,
    ]).toEqual(["none", 0, 0]);
    expect([secondList, secondRun]).toEqual([firstList, firstRun]);
    expect(
      JSON.parse(firstList).results.map(
        (descriptor: { id: string }) => descriptor.id,
      ),
    ).toEqual(["pkg-a/a.test.ts::testA", "pkg-b/b.test.ts::testB"]);
  });
});

const FILE_LISTED = JSON.stringify({
  results: [
    { id: "file.test.ts::fromFile", name: "fromFile", file: "file.test.ts" },
  ],
});

const FILE_RAN = JSON.stringify({
  passed: true,
  covered: [{ file: "src/from-file.ts", startLine: 1, endLine: 2 }],
});

function fileManifestFixture() {
  return {
    list: nodePrintJsonCmd([
      { id: "file.test.ts::fromFile", name: "fromFile", file: "file.test.ts" },
    ]),
    run: nodePrintJsonCmd({
      passed: true,
      covered: [{ file: "src/from-file.ts", startLine: 1, endLine: 2 }],
    }),
    coverage_format: "json",
  };
}

async function startRawRepoApi(
  status: number,
  body: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    response.writeHead(
      request.url === "/api/repos/acme/widgets" ? status : 404,
    );
    response.end(request.url === "/api/repos/acme/widgets" ? body : "");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function listTool() {
  return toolHandlers(registerListTestsTool, "full")["lore_list_tests"];
}

function runTool() {
  return toolHandlers(registerRunTestTool, "full")["lore_run_test"];
}

function createTestRepo(repoConfig: { manifest?: unknown; remote?: string }): {
  root: string;
  leave: () => void;
} {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "lore-t387-"));

  execSync("git init -q", { cwd: root });

  if (repoConfig.remote) {
    execSync(`git remote add origin ${repoConfig.remote}`, { cwd: root });
  }

  if (repoConfig.manifest !== undefined) {
    mkdirSync(join(root, ".lore"), { recursive: true });
    writeFileSync(
      join(root, ".lore", "test-commands.yml"),
      stringify(repoConfig.manifest),
    );
  }

  process.chdir(root);

  return {
    root,
    leave: () => {
      process.chdir(previous);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function startRepoSettingsApi(testCommands: unknown): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: Server = createServer((request, response) => {
    if (request.url === "/api/repos/acme/widgets") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          id: "repo-1",
          owner: "acme",
          name: "widgets",
          full_name: "acme/widgets",
          team: null,
          onboarded_at: "2026-01-01T00:00:00.000Z",
          last_ingested_at: null,
          onboarding_pr_url: null,
          onboarding_pr_merged: true,
          settings: { test_commands: testCommands },
          outcome_stats: null,
        }),
      );

      return;
    }

    response.writeHead(404);
    response.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function polyglotManifestFixture() {
  return [
    {
      cwd: "pkg-a",
      list: nodePrintJsonCmd([
        {
          id: "pkg-a/a.test.ts::testA",
          name: "testA",
          file: "pkg-a/a.test.ts",
        },
      ]),
      run: nodePolyglotRunCmd("pkg-a", "pkg-a/a.ts"),
      coverage_format: "json",
    },
    {
      cwd: "pkg-b",
      list: nodePrintJsonCmd([
        {
          id: "pkg-b/b.test.ts::testB",
          name: "testB",
          file: "pkg-b/b.test.ts",
        },
      ]),
      run: nodePolyglotRunCmd("pkg-b", "pkg-b/b.ts"),
      coverage_format: "json",
    },
  ];
}

function nodePrintJsonCmd(jsonValue: unknown): string {
  const encoded = Buffer.from(JSON.stringify(jsonValue)).toString("base64");

  return `node -e "process.stdout.write(Buffer.from('${encoded}','base64').toString())"`;
}

function nodePolyglotRunCmd(pkgName: string, coveredFile: string): string {
  const script = [
    `const path = require('path');`,
    `if (path.basename(process.cwd()) !== '${pkgName}' || !process.argv[1].startsWith('${pkgName}/')) process.exit(1);`,
    `process.stdout.write(JSON.stringify({passed:true,covered:[{file:'${coveredFile}',startLine:1,endLine:3}]}));`,
  ].join(" ");
  const encoded = Buffer.from(script).toString("base64");

  return `node -e "eval(Buffer.from('${encoded}','base64').toString())" {selector}`;
}
