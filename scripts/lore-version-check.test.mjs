import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  SETTLE_MS,
  behindLine,
  isAbove,
  releaseBehindLine,
} from "./lore-version-check.mjs";

const SCRIPT = resolve(import.meta.dirname, "lore-version-check.mjs");
const BUILT = "0ld0000aaaabbbbccccddddeeeeffff0000111122";

test("behindLine names the built and latest builds when the adapter is behind", () => {
  assert.equal(
    behindLine(BUILT, "abc1234", "behind"),
    "[lore] Your Lore MCP is behind the deployed version (0ld0000 → abc1234). Ask Claude to run lore_update.",
  );
});

test("behindLine treats an unknown relation as behind", () => {
  assert.match(behindLine(BUILT, "abc1234", "unknown"), /behind the deployed/);
});

test("behindLine prints nothing for an adapter built from the latest short sha", () => {
  assert.equal(behindLine(BUILT, "0ld0000", "unknown"), "");
});

test("behindLine prints nothing for an adapter ahead of the deployed build", () => {
  assert.equal(behindLine(BUILT, "abc1234", "ahead"), "");
});

test("behindLine prints nothing without a built or latest build", () => {
  assert.equal(behindLine("", "abc1234", "unknown"), "");
  assert.equal(behindLine(BUILT, null, "unknown"), "");
});

const BEHIND_LINE =
  "[lore] Lore 2.5.0 is out and this laptop still runs 2.4.0. Restart Claude Code; if the line stays, run: npx -y @re-cinq/lore-mcp@latest setup";
const ELEVEN_MINUTES = 11 * 60 * 1000;

test("isAbove holds for 2.5.0 over 2.4.0 and for 2.10.0 over 2.9.0", () => {
  assert.equal(isAbove("2.5.0", "2.4.0"), true);
  assert.equal(isAbove("2.10.0", "2.9.0"), true);
  assert.equal(isAbove("3.0.0", "2.9.9"), true);
});

test("isAbove does not hold for the same release or for an older one", () => {
  assert.equal(isAbove("2.4.0", "2.4.0"), false);
  assert.equal(isAbove("2.4.0", "2.5.0"), false);
  assert.equal(isAbove("2.9.0", "2.10.0"), false);
});

test("isAbove does not hold for 0.0.0-dev, an empty version or text that is no version", () => {
  assert.equal(isAbove("2.5.0", "0.0.0-dev"), false);
  assert.equal(isAbove("2.5.0", ""), false);
  assert.equal(isAbove("2.5.0", undefined), false);
  assert.equal(isAbove("npm error code E404", "2.4.0"), false);
  assert.equal(isAbove("2.5.0-rc.1", "2.4.0"), false);
});

test("releaseBehindLine names 2.5.0 and 2.4.0 when a session saw 2.5.0 ten minutes ago", () => {
  assert.equal(
    releaseBehindLine({
      installed: "2.4.0",
      newest: "2.5.0",
      sighting: { version: "2.5.0", at: 1_000 },
      now: 1_000 + SETTLE_MS,
    }),
    BEHIND_LINE,
  );
});

test("releaseBehindLine is empty with no sighting, a sighting of 2.4.9 or one nine minutes old", () => {
  const behind = { installed: "2.4.0", newest: "2.5.0", now: SETTLE_MS };

  assert.equal(releaseBehindLine({ ...behind, sighting: null }), "");
  assert.equal(
    releaseBehindLine({ ...behind, sighting: { version: "2.4.9", at: 0 } }),
    "",
  );
  assert.equal(
    releaseBehindLine({
      ...behind,
      sighting: { version: "2.5.0", at: 60_000 },
    }),
    "",
  );
});

test("releaseBehindLine is empty when the laptop runs the newest release, however old the sighting", () => {
  assert.equal(
    releaseBehindLine({
      installed: "2.5.0",
      newest: "2.5.0",
      sighting: { version: "2.5.0", at: 0 },
      now: SETTLE_MS * 2,
    }),
    "",
  );
});

const FAKE_NPM = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(process.env.NPM_CALLS, process.argv.slice(2).join(" ") + "\\n");
const answer = process.env.NPM_ANSWER;
if (answer === "hang") setTimeout(() => {}, 20_000);
else if (answer === "E404") { console.error("npm error code E404"); process.exit(1); }
else console.log(answer);
`;

let sandbox;
let home;
let npmCalls;
let api;
let apiRequests;

function writeInstalled(text) {
  writeFileSync(join(home, ".lore/installed.json"), text);
}

function sawRelease(version, ageMs) {
  const seen = join(home, ".lore/newer-release-seen");
  const at = new Date(Date.now() - ageMs);

  writeFileSync(seen, `${version}\n`);
  utimesSync(seen, at, at);
}

function sighting() {
  const seen = join(home, ".lore/newer-release-seen");

  return existsSync(seen) ? readFileSync(seen, "utf8") : null;
}

function check(env) {
  const started = Date.now();
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LORE_NPM: join(sandbox, "npm"),
      NPM_CALLS: npmCalls,
      NPM_ANSWER: "2.5.0",
      ...env,
    },
  });
  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));

  return new Promise((resolveRun) => {
    child.on("close", (status) => {
      resolveRun({ status, stdout, stderr, tookMs: Date.now() - started });
    });
  });
}

function npmWasCalled() {
  return existsSync(npmCalls);
}

beforeEach(async () => {
  sandbox = mkdtempSync(join(tmpdir(), "lore-version-check-"));
  home = join(sandbox, "home");
  npmCalls = join(sandbox, "npm-calls");
  mkdirSync(join(home, ".lore"), { recursive: true });
  writeFileSync(join(sandbox, "npm"), FAKE_NPM, { mode: 0o755 });
  apiRequests = [];
  api = createServer((request, response) => {
    apiRequests.push(request.url);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ latest: { build: "abc1234" } }));
  });
  await new Promise((listening) => api.listen(0, "127.0.0.1", listening));
});

afterEach(async () => {
  await new Promise((closed) => api.close(closed));
  rmSync(sandbox, { recursive: true, force: true });
});

function apiEnv() {
  return {
    LORE_API_URL: `http://127.0.0.1:${api.address().port}`,
    LORE_INGEST_TOKEN: "token",
  };
}

test("prints the line for installed 2.4.0 and npm 2.5.0 once a session saw 2.5.0 eleven minutes ago", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({});

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: `${BEHIND_LINE}\n` },
  );
  assert.equal(
    readFileSync(npmCalls, "utf8"),
    "view @re-cinq/lore-mcp version\n",
  );
});

test("prints nothing the first time it sees 2.5.0, and records it", async () => {
  writeInstalled('{"version":"2.4.0"}');

  const run = await check({});

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: "" },
  );
  assert.equal(sighting(), "2.5.0\n");
});

test("prints nothing for a session that starts a minute after the one that first saw 2.5.0", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", 60_000);

  const run = await check({});

  assert.equal(run.stdout, "");
});

test("starts the wait again when npm answers 2.6.0 after a sighting of 2.5.0", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({ NPM_ANSWER: "2.6.0" });

  assert.equal(run.stdout, "");
  assert.equal(sighting(), "2.6.0\n");
});

test("prints nothing and forgets the sighting once installed.json says 2.5.0", async () => {
  writeInstalled('{"version":"2.5.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({});

  assert.equal(run.stdout, "");
  assert.equal(sighting(), null);
});

test("prints nothing for installed 2.6.0 when npm was rolled back to 2.5.0", async () => {
  writeInstalled('{"version":"2.6.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({});

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: "" },
  );
});

test("prints nothing and exits 0 when npm answers E404", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({ NPM_ANSWER: "E404" });

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
});

test("prints nothing and exits 0 when there is no npm to run", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({ LORE_NPM: join(sandbox, "no-such-npm") });

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
});

test("prints nothing when npm answers text that is no version", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({ NPM_ANSWER: "<html>proxy sign-in</html>" });

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
});

test("keeps the sighting of 2.5.0 when npm answers text that is no version", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  await check({ NPM_ANSWER: "<html>proxy sign-in</html>" });

  assert.equal(sighting(), "2.5.0\n");
});

test("prints the line again at the next session start, because a sighting of the same release keeps its first date", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  await check({});
  const run = await check({});

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: `${BEHIND_LINE}\n` },
  );
});

test("gives up on an npm that has not answered after 3 seconds", async () => {
  writeInstalled('{"version":"2.4.0"}');
  sawRelease("2.5.0", ELEVEN_MINUTES);

  const run = await check({ NPM_ANSWER: "hang" });

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: "" },
  );
  assert.ok(run.tookMs < 8_000, `took ${run.tookMs} ms`);
});

test("does not ask npm for an installed 0.0.0-dev", async () => {
  writeInstalled('{"version":"0.0.0-dev"}');

  const run = await check({});

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
  assert.equal(npmWasCalled(), false);
});

test("prints nothing for an installed.json with no version, and asks neither npm nor lore-api", async () => {
  writeInstalled("{}");
  writeFileSync(join(home, ".lore/mcp-build-head"), `${BUILT}\n`);

  const run = await check(apiEnv());

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
  assert.equal(npmWasCalled(), false);
  assert.deepEqual(apiRequests, []);
});

test("prints nothing for an installed.json that is not JSON, and asks neither npm nor lore-api", async () => {
  writeInstalled("{ half a file");
  writeFileSync(join(home, ".lore/mcp-build-head"), `${BUILT}\n`);

  const run = await check(apiEnv());

  assert.deepEqual(
    { status: run.status, stdout: run.stdout },
    { status: 0, stdout: "" },
  );
  assert.equal(npmWasCalled(), false);
  assert.deepEqual(apiRequests, []);
});

test("does not ask lore-api for latest.build when installed.json exists", async () => {
  writeInstalled('{"version":"2.4.0"}');
  writeFileSync(join(home, ".lore/mcp-build-head"), `${BUILT}\n`);

  const run = await check(apiEnv());

  assert.equal(run.stdout, "");
  assert.deepEqual(apiRequests, []);
});

test("an install with no installed.json is still compared with lore-api's latest.build, and npm is not asked", async () => {
  writeFileSync(join(home, ".lore/mcp-build-head"), `${BUILT}\n`);

  const run = await check(apiEnv());

  assert.equal(
    run.stdout,
    "[lore] Your Lore MCP is behind the deployed version (0ld0000 → abc1234). Ask Claude to run lore_update.\n",
  );
  assert.deepEqual(apiRequests, ["/api/versions"]);
  assert.equal(npmWasCalled(), false);
});

test("prints nothing and exits 0 with neither installed.json nor a build marker", async () => {
  const run = await check(apiEnv());

  assert.deepEqual(
    { status: run.status, stdout: run.stdout, stderr: run.stderr },
    { status: 0, stdout: "", stderr: "" },
  );
});
