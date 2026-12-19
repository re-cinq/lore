import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const VERSION_CHECK = resolve(import.meta.dirname, "lore-version-check.mjs");
const DOCTOR = resolve(import.meta.dirname, "lore-doctor.sh");
const STATUSLINE = resolve(import.meta.dirname, "lore-statusline.sh");
const MARKER_SHA = "0ld0000aaaabbbbccccddddeeeeffff0000111122";

const FAKE_NPM = [
  "#!/usr/bin/env node",
  'const { appendFileSync } = require("node:fs");',
  'appendFileSync(process.env.NPM_CALLS, process.argv.slice(2).join(" ") + String.fromCharCode(10));',
  'console.log(process.env.NPM_ANSWER || "2.5.0");',
  "",
].join("\n");

function runVersionCheck(scriptEnv) {
  const child = spawn(process.execPath, [VERSION_CHECK], { env: scriptEnv });
  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));

  return new Promise((done) => {
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

test("lore-version-check ignores ~/.lore/mcp-build-head when installed.json is absent and only reports npm behind for installed.json", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "lore-vc-accept-"));
  const home = join(sandbox, "home");
  const npmCalls = join(sandbox, "npm-calls");
  const apiRequests = [];
  const api = createServer((req, res) => {
    apiRequests.push(req.url);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ latest: { build: "abc1234" } }));
  });

  mkdirSync(join(home, ".lore"), { recursive: true });
  writeFileSync(
    join(home, ".lore", "mcp-build-head"),
    [MARKER_SHA, ""].join(String.fromCharCode(10)),
  );
  writeFileSync(join(sandbox, "npm"), FAKE_NPM, { mode: 0o755 });
  await new Promise((listening) => api.listen(0, "127.0.0.1", listening));

  try {
    const baseEnv = {
      PATH: process.env.PATH,
      HOME: home,
      LORE_NPM: join(sandbox, "npm"),
      NPM_CALLS: npmCalls,
      NPM_ANSWER: "2.5.0",
      LORE_API_URL: `http://127.0.0.1:${api.address().port}`,
      LORE_INGEST_TOKEN: "token",
    };

    const checkoutOnly = await runVersionCheck(baseEnv);

    assert.deepEqual(checkoutOnly, { status: 0, stdout: "", stderr: "" });
    assert.deepEqual(apiRequests, []);
    assert.equal(existsSync(npmCalls), false);

    writeFileSync(
      join(home, ".lore", "installed.json"),
      JSON.stringify({ version: "2.4.0" }),
    );
    const seenPath = join(home, ".lore", "newer-release-seen");
    const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000);

    writeFileSync(seenPath, "2.5.0" + String.fromCharCode(10));
    utimesSync(seenPath, elevenMinutesAgo, elevenMinutesAgo);

    const installedRun = await runVersionCheck(baseEnv);

    assert.equal(installedRun.status, 0);
    assert.match(installedRun.stdout, /^\[lore\] Lore 2.5\.0 is out/);
    assert.doesNotMatch(installedRun.stdout, /lore_update/);
  } finally {
    await new Promise((closed) => api.close(closed));
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("lore-doctor.sh and lore-statusline.sh do not read ~/.lore/mcp-build-head", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "lore-scripts-accept-"));
  const home = join(sandbox, "home");
  const bin = join(sandbox, "bin");
  const repoSlug = `acme/accept-${process.pid}`;
  const hash = createHash("md5").update(repoSlug).digest("hex");
  const statusCache = `/tmp/lore-status-${hash}.json`;

  mkdirSync(join(home, ".lore", "bin"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills", "lore-help"), { recursive: true });
  mkdirSync(bin, { recursive: true });

  writeFileSync(
    join(home, ".lore", "mcp-build-head"),
    MARKER_SHA + String.fromCharCode(10),
  );
  writeFileSync(
    join(home, ".lore", "session.json"),
    JSON.stringify({
      sessions: { "https://lore-api.example.test": { token: "tok" } },
    }),
    { mode: 0o600 },
  );

  const versionsPayload = JSON.stringify({
    latest: { build: "abc1234" },
    lore: {},
    floor: { error: "none" },
    database: { migration: null, floorMigration: null },
    agentImage: null,
  });

  writeFileSync(
    join(bin, "curl"),
    [
      "#!/bin/sh",
      'case "$*" in',
      '  *"-w"*) printf "200" ;;',
      `  *"/api/versions"*) printf '%s' '${versionsPayload}' ;;`,
      '  *) printf \'{"embeddings":{"consecutiveFailures":0}}\' ;;',
      "esac",
      "",
    ].join(String.fromCharCode(10)),
    { mode: 0o755 },
  );

  writeFileSync(
    join(bin, "ssh"),
    ["#!/bin/sh", "exit 1", ""].join(String.fromCharCode(10)),
    { mode: 0o755 },
  );

  const workdir = join(sandbox, "workdir");
  const oldCheckout = join(home, ".re-cinq", "lore");

  mkdirSync(workdir, { recursive: true });
  mkdirSync(oldCheckout, { recursive: true });

  try {
    const doctorRun = spawnSync("bash", [DOCTOR], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: home,
        GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
        GIT_CONFIG_SYSTEM: "/dev/null",
        LORE_API_URL: "https://lore-api.example.test",
      },
    });

    spawnSync("git", ["init", "-q"], { cwd: workdir });
    spawnSync(
      "git",
      ["remote", "add", "origin", `https://github.com/${repoSlug}.git`],
      { cwd: workdir },
    );

    spawnSync("git", ["init", "-q"], { cwd: oldCheckout });
    spawnSync("git", ["config", "user.email", "t@example.test"], {
      cwd: oldCheckout,
    });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: oldCheckout });
    writeFileSync(join(oldCheckout, "README"), "x" + String.fromCharCode(10));
    spawnSync("git", ["add", "README"], { cwd: oldCheckout });
    spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: oldCheckout });

    writeFileSync(
      statusCache,
      JSON.stringify({
        onboarded: true,
        running: 0,
        pr_ready: 0,
        memories: 2,
        auto_review: false,
        stale: false,
      }),
    );

    const statusRun = spawnSync("bash", [STATUSLINE], {
      encoding: "utf8",
      input: JSON.stringify({
        model: { display_name: "Claude" },
        workspace: { current_dir: workdir },
        context_window: { used_percentage: 10 },
        cost: { total_duration_ms: 1000 },
      }),
      env: {
        PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: home,
      },
    });

    assert.equal(statusRun.status, 0);
    assert.match(statusRun.stdout, /2 memories/);
    assert.deepEqual(
      {
        doctorShowsMarker: doctorRun.stdout.includes("0ld0000"),
        statusShowsMcpUpdate: statusRun.stdout.includes("MCP update"),
      },
      {
        doctorShowsMarker: false,
        statusShowsMcpUpdate: false,
      },
    );
  } finally {
    rmSync(statusCache, { force: true });
    rmSync(sandbox, { recursive: true, force: true });
  }
});
