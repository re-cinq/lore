import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const SECONDARY_ORG = "secondary-org";
const REPO = `${SECONDARY_ORG}/pilot`;
const SECONDARY_INSTALLATION_ID = "81111111";
const EXPECTED_TOKEN = `ghs_inst_${SECONDARY_INSTALLATION_ID}`;

test("resolves the PR repository owner's installation for GitHub API calls and git fetch without GITHUB_APP_INSTALLATION_ID", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lore-review-inst-"));

  t.after(() => rm(root, { force: true, recursive: true }));
  const repository = join(root, "origin");

  await mkdir(repository);
  const git = (...args) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  const commit = async (files, message) => {
    await Promise.all(
      Object.entries(files).map(async ([path, body]) => {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), body);
      }),
    );
    git("add", ".");
    git("commit", "-qm", message);

    return git("rev-parse", "HEAD");
  };

  git("init", "-q");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Collector test");
  const base = await commit({ "limit.ts": "export const limit = 1;" }, "base");
  const head = await commit({ "limit.ts": "export const limit = 2;" }, "head");
  const gitAuthFile = join(root, "git-auth.log");
  const apiAuthFile = join(root, "api-auth.log");
  const shim = join(root, "git");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();

  await writeFile(
    shim,
    `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
if (process.argv.includes("fetch") && process.env.GIT_CONFIG_VALUE_0) {
  fs.appendFileSync(${JSON.stringify(gitAuthFile)}, process.env.GIT_CONFIG_VALUE_0 + "\\n");
}
const args = process.argv.slice(2).map((arg) =>
  arg === ${JSON.stringify(`https://github.com/${REPO}.git`)}
    ? ${JSON.stringify("file://" + repository)}
    : arg
);
process.exit(spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" }).status);
`,
    { mode: 0o700 },
  );

  const mock = join(root, "github.mjs");

  await writeFile(
    mock,
    `
import { appendFileSync } from "node:fs";
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input instanceof Request ? input.url : input.toString());
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  const auth = headers.get("authorization") ?? "";
  if (url.hostname === "lore-api.test" && url.pathname === "/api/github/installations") {
    return json([{
      installation_id: ${JSON.stringify(SECONDARY_INSTALLATION_ID)},
      account_login: ${JSON.stringify(SECONDARY_ORG)},
      account_type: "Organization",
      repository_selection: "all",
      suspended_at: null,
      installed_at: "2026-09-10T20:00:00.000Z",
      updated_at: "2026-09-10T20:00:00.000Z",
    }]);
  }
  if (url.pathname === "/orgs/${SECONDARY_ORG}/installation" || url.pathname === "/repos/${REPO}/installation") {
    return json({
      id: Number(${JSON.stringify(SECONDARY_INSTALLATION_ID)}),
      account: { login: ${JSON.stringify(SECONDARY_ORG)}, type: "Organization" },
      repository_selection: "all",
      suspended_at: null,
    });
  }
  if (url.pathname === "/app/installations") {
    return json([{
      id: Number(${JSON.stringify(SECONDARY_INSTALLATION_ID)}),
      account: { login: ${JSON.stringify(SECONDARY_ORG)}, type: "Organization" },
      repository_selection: "all",
      suspended_at: null,
    }]);
  }
  if (url.pathname === "/app/installations/${SECONDARY_INSTALLATION_ID}/access_tokens") {
    return json({ token: ${JSON.stringify(EXPECTED_TOKEN)}, expires_at: "2099-01-01T00:00:00Z" }, 201);
  }
  if (url.pathname === "/repos/${REPO}/pulls/42") {
    appendFileSync(${JSON.stringify(apiAuthFile)}, "pull:" + auth + "\\n");
    return json({
      number: 42,
      title: "Adjust limit",
      state: "open",
      head: { sha: ${JSON.stringify(head)} },
      base: { sha: ${JSON.stringify(base)} },
      html_url: "https://github.com/${REPO}/pull/42",
    });
  }
  if (url.pathname.startsWith("/repos/${REPO}/compare/")) {
    appendFileSync(${JSON.stringify(apiAuthFile)}, "compare:" + auth + "\\n");
    return json({ merge_base_commit: { sha: ${JSON.stringify(base)} } });
  }
  if (/\\/(reviews|comments)$/.test(url.pathname)) {
    return json([]);
  }
  throw new Error("unexpected path " + url.toString());
};
`,
  );

  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  const run = promisify(execFile);
  const { stdout } = await run(
    process.execPath,
    [
      fileURLToPath(new URL("./lore-review-pr.mjs", import.meta.url)),
      "--repo",
      REPO,
      "--pr",
      "42",
      "--head",
      head,
    ],
    {
      env: {
        PATH: root + ":" + process.env.PATH,
        HOME: root,
        GITHUB_APP_ID: "12345",
        GITHUB_APP_PRIVATE_KEY: privateKey,
        LORE_API_URL: "http://lore-api.test",
        LORE_INGEST_TOKEN: "ingest-token",
        LORE_STATION_TOKEN: "station-token",
        NODE_OPTIONS: "--import=" + mock,
      },
    },
  );

  const evidence = JSON.parse(stdout);
  const apiAuthLines = (await readFile(apiAuthFile, "utf8")).trim().split("\n");
  const gitAuthLine = (await readFile(gitAuthFile, "utf8")).trim();
  const expectedBasic =
    "Authorization: Basic " +
    Buffer.from(`x-access-token:${EXPECTED_TOKEN}`).toString("base64");

  assert.deepEqual(
    {
      changedPath: evidence.code_evidence.files[0].path,
      apiAuthLines: [...new Set(apiAuthLines)],
      gitAuthLine,
    },
    {
      changedPath: "limit.ts",
      apiAuthLines: [
        `pull:token ${EXPECTED_TOKEN}`,
        `compare:token ${EXPECTED_TOKEN}`,
      ],
      gitAuthLine: expectedBasic,
    },
  );
});
