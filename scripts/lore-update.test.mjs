import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const SCRIPT = resolve(import.meta.dirname, "lore-update.sh");
const OLD_TIME = new Date(1_000_000);
const FRESH_TIME = new Date(2_000_000);
const NEWER_TIME = new Date(3_000_000);
const PACKAGES = [
  "libs/sdk",
  "libs/shared",
  "libs/server-core",
  "apps/mcp-server",
];
const SDK = "@re-cinq/lore-sdk";
const SHARED = "@re-cinq/lore-shared";

let root;
let home;
let loreDir;
let npmLog;
let marker;

const touch = (path, time) => utimesSync(path, time, time);

function git(...args) {
  const result = spawnSync("git", ["-C", loreDir, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });

  return result.stdout.trim();
}

function makeCheckout() {
  for (const pkg of PACKAGES) {
    mkdirSync(join(loreDir, pkg, "src"), { recursive: true });
    mkdirSync(join(loreDir, pkg, "dist"), { recursive: true });
    writeFileSync(join(loreDir, pkg, "src", "index.ts"), "export {};\n");
    writeFileSync(join(loreDir, pkg, "dist", "index.js"), "export {};\n");
  }
  mkdirSync(join(loreDir, "node_modules"));
  mkdirSync(join(loreDir, "scripts"));
  writeFileSync(join(loreDir, "scripts", "lore-vscode-install.sh"), "exit 0\n");
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "first");

  for (const pkg of PACKAGES) {
    touch(join(loreDir, pkg, "src", "index.ts"), OLD_TIME);
    touch(join(loreDir, pkg, "src"), OLD_TIME);
    touch(join(loreDir, pkg, "dist", "index.js"), FRESH_TIME);
  }
}

function makeNpmStub() {
  const bin = join(root, "bin");

  mkdirSync(bin);
  const npm = join(bin, "npm");

  writeFileSync(
    npm,
    `#!/bin/sh\necho "$*" >> "$NPM_LOG"\nexit "\${NPM_EXIT:-0}"\n`,
  );
  chmodSync(npm, 0o755);

  return bin;
}

function runUpdate({ npmExit = 0 } = {}) {
  const result = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      HOME: home,
      LORE_DIR: loreDir,
      NPM_LOG: npmLog,
      NPM_EXIT: String(npmExit),
      PATH: `${join(root, "bin")}:/usr/bin:/bin`,
    },
  });
  const npmCalls = existsSync(npmLog)
    ? readFileSync(npmLog, "utf8").split("\n").filter(Boolean)
    : [];
  const builds = npmCalls.filter((call) => call.startsWith("run build"));
  const savedMarker = existsSync(marker)
    ? readFileSync(marker, "utf8").trim()
    : null;

  return { status: result.status, builds, marker: savedMarker };
}

const buildWorkspaces = (build) =>
  build.split(" ").filter((_, index, words) => words[index - 1] === "-w");

describe("lore-update.sh", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lore-update-"));
    home = join(root, "home");
    loreDir = join(root, "lore");
    npmLog = join(root, "npm.log");
    marker = join(home, ".lore", "mcp-build-head");
    mkdirSync(join(home, ".lore"), { recursive: true });
    mkdirSync(loreDir);
    makeNpmStub();
    makeCheckout();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("builds the sdk before shared", () => {
    rmSync(join(loreDir, "apps/mcp-server/dist/index.js"));
    const { builds } = runUpdate();

    assert.equal(builds.length, 1);
    assert.deepEqual(buildWorkspaces(builds[0]).slice(0, 2), [SDK, SHARED]);
  });

  it("builds when a libs/sdk/src file is newer than libs/sdk/dist/index.js", () => {
    writeFileSync(marker, git("rev-parse", "HEAD") + "\n");
    touch(join(loreDir, "libs/sdk/src/index.ts"), NEWER_TIME);
    const { builds } = runUpdate();

    assert.equal(builds.length, 1);
  });

  const staleMarkers = [
    ["holds another commit", "0000000000000000000000000000000000000000\n"],
    ["is missing", null],
  ];

  for (const [name, content] of staleMarkers) {
    it(`builds an up-to-date checkout when the marker ${name}`, () => {
      if (content !== null) {
        writeFileSync(marker, content);
      }
      const head = git("rev-parse", "HEAD");
      const { builds, marker: saved } = runUpdate();

      assert.equal(builds.length, 1);
      assert.equal(saved, head);
    });
  }

  it("exits 1 and keeps the marker when the build fails", () => {
    writeFileSync(marker, "oldmarker\n");
    rmSync(join(loreDir, "apps/mcp-server/dist/index.js"));
    const outcome = runUpdate({ npmExit: 1 });

    assert.deepEqual(
      {
        status: outcome.status,
        marker: outcome.marker,
        builds: outcome.builds.length,
      },
      { status: 1, marker: "oldmarker", builds: 1 },
    );
  });

  it("builds nothing when the marker holds HEAD and every dist is fresh", () => {
    const head = git("rev-parse", "HEAD");

    writeFileSync(marker, head + "\n");
    const outcome = runUpdate();

    assert.deepEqual(
      {
        status: outcome.status,
        marker: outcome.marker,
        builds: outcome.builds,
      },
      { status: 0, marker: head, builds: [] },
    );
  });
});
