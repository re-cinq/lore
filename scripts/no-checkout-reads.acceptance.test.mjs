import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const DOCTOR_PATH = join(SCRIPTS_DIR, "lore-doctor.sh");
const STATUSLINE_PATH = join(SCRIPTS_DIR, "lore-statusline.sh");
const VSCODE_INSTALL_PATH = join(SCRIPTS_DIR, "lore-vscode-install.sh");

function writeExecutable(path, lines) {
  const body = Array.isArray(lines) ? lines.join(NL) : lines;

  writeFileSync(path, `${body}${NL}`);
  chmodSync(path, 0o755);
}

function digestOfSkill(skillDir) {
  const hash = createHash("sha256");

  hash
    .update("SKILL.md\u0000")
    .update(readFileSync(join(skillDir, "SKILL.md")));

  return hash.digest("hex");
}

function runDoctor({
  withOldCheckout = false,
  missingSkill = false,
  missingBinAndHooks = false,
  missingInstalledJson = false,
  staleSkill = false,
  installedJsonRaw,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-doctor-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const loreBin = join(loreDir, "bin");
    const skillDir = join(home, ".claude", "skills", "lore-help");

    mkdirSync(bin, { recursive: true });
    mkdirSync(loreBin, { recursive: true });
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });

    const npxBin = join(bin, "npx");

    writeExecutable(npxBin, [
      "#!/bin/sh",
      'case "${1:-}" in -v|--version) echo "10.9.0"; exit 0 ;; esac',
      "exit 0",
    ]);
    writeExecutable(join(bin, "npm"), [
      "#!/bin/sh",
      'case " $* " in',
      '  *" config get "*|*" config "*" get "*) echo "undefined"; exit 0 ;;',
      '  *" view "*) echo "2.4.0"; exit 0 ;;',
      "esac",
      "exit 0",
    ]);
    writeExecutable(join(bin, "claude"), ["#!/bin/sh", "exit 0"]);
    writeExecutable(join(bin, "specify"), ["#!/bin/sh", "exit 0"]);
    writeExecutable(join(bin, "ssh"), [
      "#!/bin/sh",
      'echo "Hi! You have successfully authenticated" >&2',
      "exit 1",
    ]);
    writeExecutable(join(bin, "curl"), [
      "#!/bin/sh",
      'case "$*" in',
      '  *"-w"*) printf "200" ;;',
      `  *"/healthz"*) printf '%s' '${JSON.stringify({ embeddings: { consecutiveFailures: 0 } })}' ;;`,
      '  *) printf "" ;;',
      "esac",
    ]);

    if (!missingBinAndHooks) {
      for (const script of [
        "lore-mcp",
        "lore-doctor.sh",
        "lore-statusline.sh",
        "lore-status-cache.sh",
        "lore-merge-settings.js",
        "lore-version-check.mjs",
      ]) {
        writeExecutable(join(loreBin, script), ["#!/bin/sh", "exit 0"]);
      }
    }

    let digests = {};

    if (!missingSkill) {
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), `# lore-help${NL}`);
      digests = { "lore-help": digestOfSkill(skillDir) };

      if (staleSkill) {
        writeFileSync(join(skillDir, "SKILL.md"), `# lore-help (edited)${NL}`);
      }
    }

    if (!missingInstalledJson) {
      writeFileSync(
        join(loreDir, "installed.json"),
        installedJsonRaw ??
          JSON.stringify({
            version: "2.4.0",
            commit: "feed123",
            skills: ["lore-help"],
            bin: ["lore-mcp", "lore-doctor.sh", "lore-statusline.sh"],
            digests,
          }),
      );
    }
    writeFileSync(
      join(loreDir, "agent-id"),
      `11111111-1111-1111-1111-111111111111${NL}`,
    );
    writeFileSync(
      join(loreDir, "session.json"),
      JSON.stringify({
        sessions: {
          "https://lore-api.example.test": { token: "fixture-token" },
        },
      }),
      { mode: 0o600 },
    );

    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "lore-context": {
            type: "stdio",
            command: join(loreBin, "lore-mcp"),
            args: [],
            env: {
              LORE_API_URL: "https://lore-api.example.test",
              LORE_NODE: process.execPath,
              LORE_NPX: npxBin,
            },
          },
        },
      }),
    );

    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify(
        missingBinAndHooks
          ? {}
          : {
              hooks: {
                SessionStart: [
                  {
                    matcher: "",
                    hooks: [
                      {
                        type: "command",
                        command:
                          "node ~/.lore/bin/lore-merge-settings.js 2>/dev/null; node ~/.lore/bin/lore-version-check.mjs 2>/dev/null",
                      },
                      {
                        type: "command",
                        command: "bash ~/.lore/bin/lore-status-cache.sh &",
                      },
                    ],
                  },
                ],
              },
              statusLine: {
                type: "command",
                command: "~/.lore/bin/lore-statusline.sh",
              },
            },
      ),
    );

    if (withOldCheckout) {
      mkdirSync(join(home, ".re-cinq", "lore"), { recursive: true });
    }

    const result = spawnSync("bash", [DOCTOR_PATH], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: home,
        GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
        GIT_CONFIG_SYSTEM: "/dev/null",
        LORE_API_URL: "https://lore-api.example.test",
      },
    });

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("lore-doctor.sh passes on an npx-installed home with ~/.lore/installed.json and ~/.lore/bin/ without reading ~/.re-cinq/lore", () => {
  const clean = runDoctor({ withOldCheckout: false });

  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.doesNotMatch(clean.stdout, /✗/);
  assert.doesNotMatch(clean.stdout, /\.re-cinq\/lore/);

  const withLeftover = runDoctor({ withOldCheckout: true });

  assert.equal(
    withLeftover.status,
    0,
    withLeftover.stdout + withLeftover.stderr,
  );
  assert.doesNotMatch(withLeftover.stdout, /✗/);

  const checkoutLines = withLeftover.stdout
    .split(NL)
    .filter((line) => line.includes(".re-cinq/lore"));

  assert.equal(checkoutLines.length, 1);
  assert.match(checkoutLines[0], /can be deleted/i);
});

test("lore-doctor.sh checks skills from ~/.lore/installed.json and prints no ~/.re-cinq/lore fix hints when install pieces are missing", () => {
  const broken = runDoctor({
    missingSkill: true,
    missingBinAndHooks: true,
  });

  assert.notEqual(broken.status, 0);
  assert.match(broken.stdout, /✗.*skills/i);
  assert.doesNotMatch(broken.stdout, /\.re-cinq\/lore/);
  assert.doesNotMatch(broken.stdout, /scripts\/install\.sh/);
});

test("lore-vscode-install.sh installs lore-vscode.vsix from ~/.lore/bin/ using ~/.lore/installed.json without ~/.re-cinq/lore", () => {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-vscode-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const loreBin = join(loreDir, "bin");
    const callsLog = join(root, "code-calls.log");
    const stateFile = join(root, "installed-extensions");

    mkdirSync(bin, { recursive: true });
    mkdirSync(loreBin, { recursive: true });

    writeFileSync(
      join(loreDir, "installed.json"),
      JSON.stringify({
        version: "2.4.0",
        commit: "feed123",
        skills: [],
        bin: [],
        digests: {},
      }),
    );
    writeFileSync(join(loreBin, "lore-vscode.vsix"), "PK\x03\x04fake-vsix");

    writeExecutable(join(bin, "code"), [
      "#!/bin/sh",
      `echo "$*" >> "${callsLog}"`,
      'case "${1:-}" in',
      `  --list-extensions) [ -f "${stateFile}" ] && cat "${stateFile}"; exit 0 ;;`,
      `  --install-extension) echo "re-cinq.lore-vscode" > "${stateFile}"; exit 0 ;;`,
      "esac",
      "exit 0",
    ]);

    const env = {
      PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      HOME: home,
    };

    const first = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(first.status, 0, first.stdout + first.stderr);

    const firstCalls = readFileSync(callsLog, "utf8");

    assert.match(
      firstCalls,
      /--install-extension \S*lore-vscode\.vsix --force/,
    );
    assert.doesNotMatch(firstCalls, /\.re-cinq\/lore/);

    const second = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /up to date/i);

    const installLines = readFileSync(callsLog, "utf8")
      .trim()
      .split(NL)
      .filter((line) => line.startsWith("--install-extension "));

    assert.equal(installLines.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-doctor.sh fails the skills check when an installed skill no longer matches its ~/.lore/installed.json digest", () => {
  const stale = runDoctor({ staleSkill: true });

  assert.notEqual(stale.status, 0, stale.stdout + stale.stderr);
  assert.match(stale.stdout, /✗.*skills/i);
});

test("lore-doctor.sh fails the skills check when ~/.lore/installed.json is not valid JSON or lists no digests", () => {
  const malformed = runDoctor({ installedJsonRaw: "{not json" });

  assert.notEqual(malformed.status, 0, malformed.stdout + malformed.stderr);
  assert.match(malformed.stdout, /✗.*skills/i);

  const noDigests = runDoctor({
    installedJsonRaw: JSON.stringify({
      version: "2.4.0",
      skills: ["lore-help"],
    }),
  });

  assert.notEqual(noDigests.status, 0, noDigests.stdout + noDigests.stderr);
  assert.match(noDigests.stdout, /✗.*skills/i);
});

test("lore-vscode-install.sh installs nothing and writes no marker when ~/.lore/bin/lore-vscode.vsix is missing", () => {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-vscode-missing-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const callsLog = join(root, "code-calls.log");

    mkdirSync(bin, { recursive: true });
    mkdirSync(join(loreDir, "bin"), { recursive: true });
    writeFileSync(
      join(loreDir, "installed.json"),
      JSON.stringify({ version: "2.4.0", commit: "feed123" }),
    );
    mkdirSync(join(home, ".re-cinq", "lore", "apps", "vscode-extension"), {
      recursive: true,
    });
    writeFileSync(
      join(
        home,
        ".re-cinq",
        "lore",
        "apps",
        "vscode-extension",
        "lore-vscode.vsix",
      ),
      "PK\x03\x04old-checkout",
    );

    writeExecutable(join(bin, "code"), [
      "#!/bin/sh",
      `echo "$*" >> "${callsLog}"`,
      "exit 0",
    ]);

    const result = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: home,
      },
    });

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /lore-vscode\.vsix not found/);

    let calls = "";

    try {
      calls = readFileSync(callsLog, "utf8");
    } catch {
      calls = "";
    }

    assert.doesNotMatch(calls, /--install-extension/);
    assert.throws(() =>
      readFileSync(join(loreDir, "vscode-build-head"), "utf8"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runStatusline({ installedJsonRaw } = {}) {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-statusline-"));
  const repoSlug = `acme/statusline-${basename(root)}`;
  const hash = createHash("md5").update(repoSlug).digest("hex");
  const statusCache = `/tmp/lore-status-${hash}.json`;

  try {
    const home = join(root, "home");
    const workdir = join(root, "workdir");
    const oldCheckout = join(home, ".re-cinq", "lore");
    const gitEnv = {
      PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
      HOME: home,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    };

    mkdirSync(join(home, ".lore"), { recursive: true });
    mkdirSync(workdir, { recursive: true });
    mkdirSync(oldCheckout, { recursive: true });
    writeFileSync(
      join(oldCheckout, "package.json"),
      JSON.stringify({ version: "0.0.1-checkout" }),
    );

    if (installedJsonRaw !== undefined) {
      writeFileSync(join(home, ".lore", "installed.json"), installedJsonRaw);
    }

    spawnSync("git", ["init", "-q"], { cwd: workdir, env: gitEnv });
    spawnSync(
      "git",
      ["remote", "add", "origin", `https://github.com/${repoSlug}.git`],
      { cwd: workdir, env: gitEnv },
    );

    writeFileSync(
      statusCache,
      JSON.stringify({
        onboarded: true,
        running: 1,
        pr_ready: 0,
        memories: 3,
        auto_review: true,
        stale: false,
      }),
    );

    const result = spawnSync("bash", [STATUSLINE_PATH], {
      cwd: workdir,
      encoding: "utf8",
      input: JSON.stringify({
        model: { display_name: "Claude" },
        workspace: { current_dir: workdir },
        context_window: { used_percentage: 20 },
        cost: { total_duration_ms: 5000 },
      }),
      env: gitEnv,
    });

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } finally {
    rmSync(statusCache, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

test("lore-statusline.sh prints the version from ~/.lore/installed.json without reading ~/.re-cinq/lore", () => {
  const result = runStatusline({
    installedJsonRaw: JSON.stringify({ version: "2.4.0", commit: "feed123" }),
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /◉ Lore.*v2\.4\.0.*3 memories/);
  assert.doesNotMatch(result.stdout, /0\.0\.1-checkout|\.re-cinq\/lore/);
});

test("lore-statusline.sh omits the version tag and still renders repo status when ~/.lore/installed.json is missing or invalid", () => {
  const missing = runStatusline();

  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /◉ Lore.*3 memories/);
  assert.doesNotMatch(missing.stdout, /v\d+\.\d+\.\d+/);

  const malformed = runStatusline({ installedJsonRaw: "{not valid json" });

  assert.equal(malformed.status, 0, malformed.stdout + malformed.stderr);
  assert.match(malformed.stdout, /◉ Lore.*3 memories/);
  assert.doesNotMatch(malformed.stdout, /v\d+\.\d+\.\d+/);

  const withoutVersion = runStatusline({ installedJsonRaw: "{}" });

  assert.equal(
    withoutVersion.status,
    0,
    withoutVersion.stdout + withoutVersion.stderr,
  );
  assert.match(withoutVersion.stdout, /◉ Lore.*3 memories/);
  assert.doesNotMatch(withoutVersion.stdout, /v\d+\.\d+\.\d+/);
});

test("lore-doctor.sh skips the version check and fails the skills check when ~/.lore/installed.json is missing", () => {
  const missing = runDoctor({ missingInstalledJson: true });

  assert.notEqual(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /✗.*skills/i);
  assert.doesNotMatch(
    missing.stdout,
    /Installed version|Could not read the version from installed\.json/,
  );
  assert.doesNotMatch(missing.stdout, /\.re-cinq\/lore/);
});

test("lore-vscode-install.sh builds, packages, and installs from LORE_DIR and skips rebuild when HEAD is unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-vscode-loredir-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const checkout = join(root, "checkout");
    const extDir = join(checkout, "apps", "vscode-extension");
    const npmCallsLog = join(root, "npm-calls.log");
    const codeCallsLog = join(root, "code-calls.log");
    const stateFile = join(root, "installed-extensions");
    const env = {
      PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
      HOME: home,
      LORE_DIR: checkout,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    };

    mkdirSync(bin, { recursive: true });
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({ name: "lore-vscode", version: "0.0.1" }),
    );

    spawnSync("git", ["init", "-q"], { cwd: checkout, env });
    spawnSync("git", ["config", "user.email", "t@example.test"], {
      cwd: checkout,
      env,
    });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: checkout, env });
    spawnSync("git", ["add", "."], { cwd: checkout, env });
    spawnSync(
      "git",
      ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"],
      { cwd: checkout, env },
    );

    const commitSha = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: checkout,
      encoding: "utf8",
      env,
    }).stdout.trim();

    assert.match(commitSha, /^[0-9a-f]{40}$/);

    writeExecutable(join(bin, "npm"), [
      "#!/bin/sh",
      `echo "$*" >> "${npmCallsLog}"`,
      'case "$*" in',
      `  "run package -w lore-vscode") printf 'built-vsix' > "${join(extDir, "lore-vscode.vsix")}" ;;`,
      "esac",
      "exit 0",
    ]);
    writeExecutable(join(bin, "code"), [
      "#!/bin/sh",
      `echo "$*" >> "${codeCallsLog}"`,
      'case "${1:-}" in',
      `  --list-extensions) [ -f "${stateFile}" ] && cat "${stateFile}"; exit 0 ;;`,
      `  --install-extension) echo "re-cinq.lore-vscode" > "${stateFile}"; exit 0 ;;`,
      "esac",
      "exit 0",
    ]);

    const first = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.deepEqual(readFileSync(npmCallsLog, "utf8").trim().split(NL), [
      "run build -w lore-vscode",
      "run package -w lore-vscode",
    ]);
    assert.deepEqual(readFileSync(codeCallsLog, "utf8").trim().split(NL), [
      "--list-extensions",
      `--install-extension ${join(extDir, "lore-vscode.vsix")} --force`,
    ]);
    assert.equal(
      readFileSync(join(home, ".lore", "vscode-build-head"), "utf8").trim(),
      commitSha,
    );

    const second = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(
      second.stdout,
      new RegExp(`up to date \\(${commitSha.slice(0, 8)}\\)`),
    );
    assert.deepEqual(readFileSync(npmCallsLog, "utf8").trim().split(NL), [
      "run build -w lore-vscode",
      "run package -w lore-vscode",
    ]);
    assert.deepEqual(readFileSync(codeCallsLog, "utf8").trim().split(NL), [
      "--list-extensions",
      `--install-extension ${join(extDir, "lore-vscode.vsix")} --force`,
      "--list-extensions",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-vscode-install.sh installs ~/.lore/bin/lore-vscode.vsix and records the vsix checksum when ~/.lore/installed.json is missing", () => {
  const root = mkdtempSync(
    join(tmpdir(), "lore-no-checkout-vscode-no-installed-"),
  );

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const loreBin = join(loreDir, "bin");
    const callsLog = join(root, "code-calls.log");
    const stateFile = join(root, "installed-extensions");
    const env = {
      PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
      HOME: home,
    };

    mkdirSync(bin, { recursive: true });
    mkdirSync(loreBin, { recursive: true });
    writeFileSync(join(loreBin, "lore-vscode.vsix"), "PK\x03\x04vsix-only");

    writeExecutable(join(bin, "code"), [
      "#!/bin/sh",
      `echo "$*" >> "${callsLog}"`,
      'case "${1:-}" in',
      `  --list-extensions) [ -f "${stateFile}" ] && cat "${stateFile}"; exit 0 ;;`,
      `  --install-extension) echo "re-cinq.lore-vscode" > "${stateFile}"; exit 0 ;;`,
      "esac",
      "exit 0",
    ]);

    const first = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(
      readFileSync(join(loreDir, "vscode-build-head"), "utf8").trim(),
      /lore-vscode\.vsix-$/,
    );

    const second = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env,
    });

    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /up to date/i);
    assert.deepEqual(readFileSync(callsLog, "utf8").trim().split(NL), [
      "--list-extensions",
      `--install-extension ${join(loreBin, "lore-vscode.vsix")} --force`,
      "--list-extensions",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-vscode-install.sh exits 1 and writes no marker when the editor CLI fails to install the vsix", () => {
  const root = mkdtempSync(join(tmpdir(), "lore-no-checkout-vscode-fail-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const loreBin = join(loreDir, "bin");

    mkdirSync(bin, { recursive: true });
    mkdirSync(loreBin, { recursive: true });
    writeFileSync(
      join(loreDir, "installed.json"),
      JSON.stringify({ version: "2.4.0", commit: "feed123" }),
    );
    writeFileSync(join(loreBin, "lore-vscode.vsix"), "PK\x03\x04fake-vsix");

    writeExecutable(join(bin, "code"), [
      "#!/bin/sh",
      'case "${1:-}" in',
      "  --list-extensions) exit 0 ;;",
      "  --install-extension) exit 1 ;;",
      "esac",
      "exit 0",
    ]);

    const result = spawnSync("bash", [VSCODE_INSTALL_PATH], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
        HOME: home,
      },
    });

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /install into code failed/);
    assert.equal(existsSync(join(loreDir, "vscode-build-head")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-help SKILL.md Gather snippet reports STALE and MISSING skills from ~/.lore/installed.json digests", () => {
  const root = mkdtempSync(join(tmpdir(), "lore-help-skill-drift-"));

  try {
    const home = join(root, "home");
    const loreDir = join(home, ".lore");
    const currentDir = join(home, ".claude", "skills", "lore-context");
    const staleDir = join(home, ".claude", "skills", "lore-help");
    const skillDoc = readFileSync(
      join(SCRIPTS_DIR, "..", ".claude", "skills", "lore-help", "SKILL.md"),
      "utf8",
    );
    const gatherSnippet =
      /## Gather \(all modes\)[\s\S]*?```bash\n([\s\S]*?)```/.exec(
        skillDoc,
      )?.[1] ?? "";

    mkdirSync(loreDir, { recursive: true });
    mkdirSync(currentDir, { recursive: true });
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(currentDir, "SKILL.md"), "# lore-context\n");
    writeFileSync(join(staleDir, "SKILL.md"), "# lore-help original\n");
    writeFileSync(
      join(loreDir, "installed.json"),
      JSON.stringify({
        version: "2.4.0",
        commit: "feed123",
        skills: ["lore-context", "lore-help", "lore-pr"],
        bin: [],
        digests: {
          "lore-context": digestOfSkill(currentDir),
          "lore-help": digestOfSkill(staleDir),
          "lore-pr": "0".repeat(64),
        },
      }),
    );
    writeFileSync(join(staleDir, "SKILL.md"), "# lore-help edited locally\n");

    const run = spawnSync("bash", ["-c", gatherSnippet], {
      encoding: "utf8",
      env: {
        HOME: home,
        PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      },
    });
    const driftLines = run.stdout
      .split(NL)
      .filter((line) => /^(MISSING|STALE)\s/.test(line));

    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(driftLines, ["STALE lore-help", "MISSING lore-pr"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
