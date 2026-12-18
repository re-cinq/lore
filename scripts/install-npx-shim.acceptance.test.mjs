import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const installScriptPath = join(scriptsDir, "install.sh");
const bashPath = execFileSync("which", ["bash"], { encoding: "utf8" }).trim();
const CALL_END = "--end-call--";

function writeStub(binDir, name, lines) {
  const target = join(binDir, name);
  const body = Array.isArray(lines) ? lines.join(NL) : lines;

  writeFileSync(target, `#!/bin/sh${NL}${body}${NL}`);
  chmodSync(target, 0o755);
}

function readCalls(logPath) {
  if (!existsSync(logPath)) {
    return [];
  }

  return readFileSync(logPath, "utf8")
    .split(`${CALL_END}${NL}`)
    .slice(0, -1)
    .map((entry) => (entry === "" ? [] : entry.slice(0, -1).split(NL)));
}

function makeSandbox({ withNode = true, withTripwires = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lore-install-shim-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const cwd = join(root, "cwd");
  const npxLog = join(root, "npx-calls.log");
  const tripwireLog = join(root, "tripwire.log");

  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  if (withNode) {
    symlinkSync(process.execPath, join(bin, "node"));
  }

  writeStub(bin, "npx", [
    `for arg in "$@"; do printf '%s' "$arg" >> "${npxLog}"; echo "" >> "${npxLog}"; done`,
    `echo "${CALL_END}" >> "${npxLog}"`,
    'exit "${STUB_NPX_EXIT:-0}"',
  ]);

  if (withTripwires) {
    for (const cmd of [
      "git",
      "npm",
      "claude",
      "pipx",
      "uv",
      "pip",
      "uuidgen",
      "agentdb",
      "specify",
      "python3",
      "code",
      "cursor",
      "codium",
    ]) {
      writeStub(bin, cmd, [
        `printf '%s %s' "${cmd}" "$*" >> "${tripwireLog}"`,
        `echo "" >> "${tripwireLog}"`,
        "exit 1",
      ]);
    }
  }

  return {
    root,
    home,
    bin,
    cwd,
    npxLog,
    tripwireLog,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("install.sh runs npx -y @re-cinq/lore-mcp@latest setup with forwarded arguments and skips clone, build, and registration", () => {
  const sandbox = makeSandbox({ withNode: true });

  try {
    const env = {
      HOME: sandbox.home,
      PATH: `${sandbox.bin}:/usr/bin:/bin`,
      GIT_CONFIG_GLOBAL: join(sandbox.home, ".gitconfig"),
      GIT_CONFIG_SYSTEM: "/dev/null",
      LORE_API_URL: "https://lore-api.example.test",
    };

    const defaultRun = spawnSync(bashPath, [installScriptPath], {
      cwd: sandbox.cwd,
      env,
      encoding: "utf8",
    });

    assert.equal(
      defaultRun.status,
      0,
      `install.sh should succeed via npx shim, got ${defaultRun.status}:${NL}${defaultRun.stdout}${NL}${defaultRun.stderr}`,
    );

    const argsRun = spawnSync(
      bashPath,
      [installScriptPath, "--local", "/tmp/my-checkout"],
      {
        cwd: sandbox.cwd,
        env,
        encoding: "utf8",
      },
    );

    assert.equal(
      argsRun.status,
      0,
      `install.sh should forward arguments, got ${argsRun.status}:${NL}${argsRun.stdout}${NL}${argsRun.stderr}`,
    );

    assert.deepEqual(readCalls(sandbox.npxLog), [
      ["-y", "@re-cinq/lore-mcp@latest", "setup"],
      [
        "-y",
        "@re-cinq/lore-mcp@latest",
        "setup",
        "--local",
        "/tmp/my-checkout",
      ],
    ]);

    assert.equal(
      existsSync(sandbox.tripwireLog),
      false,
      `install.sh must not invoke clone/build/registration tools, but saw:${NL}${existsSync(sandbox.tripwireLog) ? readFileSync(sandbox.tripwireLog, "utf8") : ""}`,
    );
    assert.equal(existsSync(join(sandbox.home, ".re-cinq")), false);
    assert.equal(existsSync(join(sandbox.home, ".lore")), false);
    assert.equal(existsSync(join(sandbox.home, ".claude")), false);

    const failingRun = spawnSync(bashPath, [installScriptPath], {
      cwd: sandbox.cwd,
      env: { ...env, STUB_NPX_EXIT: "7" },
      encoding: "utf8",
    });

    assert.notEqual(
      failingRun.status,
      0,
      "install.sh must propagate a non-zero exit from npx setup",
    );
  } finally {
    sandbox.cleanup();
  }
});

test("install.sh exits non-zero naming node without invoking npx when node is missing from PATH", () => {
  const sandbox = makeSandbox({ withNode: false, withTripwires: false });

  try {
    const run = spawnSync(bashPath, [installScriptPath], {
      cwd: sandbox.cwd,
      env: {
        HOME: sandbox.home,
        PATH: sandbox.bin,
      },
      encoding: "utf8",
    });
    const output = `${run.stdout}${run.stderr}`;

    assert.notEqual(run.status, 0);
    assert.match(output, /node/i);
    assert.deepEqual(readCalls(sandbox.npxLog), []);
  } finally {
    sandbox.cleanup();
  }
});

test("install.sh forwards hostile arguments to npx setup verbatim and never evaluates them", () => {
  const sandbox = makeSandbox({ withNode: true });
  const marker = join(sandbox.root, "pwned");

  try {
    const hostile = [
      "--local",
      "/tmp/dir with spaces",
      `$(touch ${marker})`,
      `; touch ${marker}`,
      "*",
    ];
    const run = spawnSync(bashPath, [installScriptPath, ...hostile], {
      cwd: sandbox.cwd,
      env: {
        HOME: sandbox.home,
        PATH: `${sandbox.bin}:/usr/bin:/bin`,
      },
      encoding: "utf8",
    });

    assert.equal(run.status, 0, `${run.stdout}${NL}${run.stderr}`);
    assert.deepEqual(readCalls(sandbox.npxLog), [
      ["-y", "@re-cinq/lore-mcp@latest", "setup", ...hostile],
    ]);
    assert.equal(
      existsSync(marker),
      false,
      "install.sh must not evaluate its arguments",
    );
  } finally {
    sandbox.cleanup();
  }
});
