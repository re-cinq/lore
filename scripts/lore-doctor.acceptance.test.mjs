import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const doctorPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "lore-doctor.sh",
);

function writeExecutable(path, lines) {
  const body = Array.isArray(lines) ? lines.join(NL) : lines;

  writeFileSync(path, `${body}${NL}`);
  chmodSync(path, 0o755);
}

function runDoctor({
  nodeVersion = null,
  loreNode = null,
  loreNpx = null,
  npmRegistry = undefined,
  npmrcRegistry = null,
  installedVersion = "2.4.0",
  adapterVersion = "2.4.0",
  withOldCheckout = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-acc-"));

  try {
    const home = join(root, "home");
    const bin = join(root, "bin");
    const loreDir = join(home, ".lore");
    const loreBin = join(loreDir, "bin");
    const claudeSkills = join(home, ".claude", "skills", "lore-help");

    mkdirSync(bin, { recursive: true });
    mkdirSync(loreBin, { recursive: true });
    mkdirSync(claudeSkills, { recursive: true });

    let nodeBin = process.execPath;

    if (nodeVersion !== null) {
      const patch = join(root, "fake-node-version.cjs");

      writeFileSync(
        patch,
        [
          '"use strict";',
          'Object.defineProperty(process, "version", { value: "v" + process.env.FAKE_NODE_VERSION });',
          'Object.defineProperty(process.versions, "node", { value: process.env.FAKE_NODE_VERSION });',
          "",
        ].join(NL),
      );
      nodeBin = join(bin, "node");
      writeExecutable(nodeBin, [
        "#!/bin/sh",
        'case "${1:-}" in',
        '  -v|--version) echo "v${FAKE_NODE_VERSION}"; exit 0 ;;',
        "esac",
        `exec "${process.execPath}" -r "${patch}" "$@"`,
      ]);
    }

    const npxBin = join(bin, "npx");

    writeExecutable(npxBin, [
      "#!/bin/sh",
      'case "${1:-}" in',
      '  -v|--version) echo "10.9.0"; exit 0 ;;',
      "esac",
      "exit 0",
    ]);

    writeExecutable(join(bin, "npm"), [
      "#!/bin/sh",
      'case " $* " in',
      '  *" config get "*|*" config "*" get "*)',
      '    echo "${FAKE_NPM_REGISTRY:-undefined}"',
      "    exit 0",
      "    ;;",
      '  *" view "*)',
      '    case " $* " in',
      `      *" --json "*) printf '%s%s%s\\n' '"' "\${FAKE_NPM_VERSION:-2.4.0}" '"' ;;`,
      '      *) echo "${FAKE_NPM_VERSION:-2.4.0}" ;;',
      "    esac",
      "    exit 0",
      "    ;;",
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
      `  *) printf '%s' '${JSON.stringify({ embeddings: { consecutiveFailures: 0 } })}' ;;`,
      "esac",
    ]);

    writeExecutable(join(loreBin, "lore-mcp"), ["#!/bin/sh", "exit 0"]);
    writeExecutable(join(loreBin, "lore-doctor.sh"), ["#!/bin/sh", "exit 0"]);
    writeFileSync(
      join(loreDir, "installed.json"),
      JSON.stringify({
        version: installedVersion,
        commit: "feed123",
        skills: ["lore-help"],
        bin: ["lore-mcp", "lore-doctor.sh"],
        digests: {},
      }),
    );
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
              LORE_NODE: loreNode ?? nodeBin,
              LORE_NPX: loreNpx ?? npxBin,
            },
          },
        },
      }),
    );
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        hooks: { SessionStart: [{ command: "re-cinq/lore" }] },
      }),
    );
    writeFileSync(join(claudeSkills, "SKILL.md"), `# help${NL}`);

    if (npmrcRegistry !== null) {
      writeFileSync(
        join(home, ".npmrc"),
        `@re-cinq:registry=${npmrcRegistry}${NL}`,
      );
    }

    if (withOldCheckout) {
      mkdirSync(join(home, ".re-cinq", "lore"), { recursive: true });
    }

    const result = spawnSync("bash", [doctorPath], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
        HOME: home,
        GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
        GIT_CONFIG_SYSTEM: "/dev/null",
        LORE_API_URL: "https://lore-api.example.test",
        FAKE_NPM_REGISTRY: npmRegistry ?? "undefined",
        FAKE_NPM_VERSION: adapterVersion,
        ...(nodeVersion !== null ? { FAKE_NODE_VERSION: nodeVersion } : {}),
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

// lore:validates specs/npx-install/spec.md#FR-026
test("lore-doctor fails with a line naming Node when it is older than 22", () => {
  const older = runDoctor({ nodeVersion: "20.18.0" });

  assert.notEqual(older.status, 0);
  assert.match(older.stdout, /✗.*node/i);

  const current = runDoctor();

  assert.match(current.stdout, /✓.*node/i);
  assert.doesNotMatch(current.stdout, /✗.*node/i);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("lore-doctor fails naming a registered node or npx path that does not exist", () => {
  const missingNode = runDoctor({
    loreNode: "/tmp/nonexistent-lore-node/node",
  });

  assert.notEqual(missingNode.status, 0);
  assert.match(missingNode.stdout, /✗.*(node|LORE_NODE)/i);
  assert.match(missingNode.stdout, /\/tmp\/nonexistent-lore-node\/node/);

  const missingNpx = runDoctor({ loreNpx: "/tmp/nonexistent-lore-npx/npx" });

  assert.notEqual(missingNpx.status, 0);
  assert.match(missingNpx.stdout, /✗.*(npx|LORE_NPX)/i);
  assert.match(missingNpx.stdout, /\/tmp\/nonexistent-lore-npx\/npx/);

  const healthy = runDoctor();

  assert.doesNotMatch(healthy.stdout, /✗.*(LORE_NODE|LORE_NPX)/);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("lore-doctor fails naming the private registry when npm config get @re-cinq:registry is another registry, and passes when unset or npmjs.org", () => {
  const privateRegistry = "https://npm.corp.example/repository/npm/";
  const privateRun = runDoctor({
    npmRegistry: privateRegistry,
    npmrcRegistry: privateRegistry,
  });

  assert.notEqual(privateRun.status, 0);
  assert.match(privateRun.stdout, /✗.*(registry|@re-cinq)/i);
  assert.match(
    privateRun.stdout,
    /https:\/\/npm\.corp\.example\/repository\/npm\//,
  );

  const unsetRun = runDoctor({ npmRegistry: undefined });

  assert.match(unsetRun.stdout, /✓.*(registry|@re-cinq)/i);
  assert.doesNotMatch(unsetRun.stdout, /✗.*(registry|@re-cinq)/i);

  const npmjsRun = runDoctor({
    npmRegistry: "https://registry.npmjs.org/",
    npmrcRegistry: "https://registry.npmjs.org/",
  });

  assert.match(npmjsRun.stdout, /✓.*(registry|@re-cinq)/i);
  assert.doesNotMatch(npmjsRun.stdout, /✗.*(registry|@re-cinq)/i);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("lore-doctor fails when installed.json version differs from the adapter's", () => {
  const mismatch = runDoctor({
    installedVersion: "2.3.0",
    adapterVersion: "2.4.0",
  });

  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stdout, /✗.*(version|installed\.json)/i);

  const match = runDoctor({
    installedVersion: "2.4.0",
    adapterVersion: "2.4.0",
  });

  assert.match(match.stdout, /✓.*(version|installed\.json)/i);
  assert.doesNotMatch(match.stdout, /✗.*(version|installed\.json)/i);
});

// lore:validates specs/npx-install/spec.md#FR-026
test("lore-doctor says an old ~/.re-cinq/lore can be deleted when it exists", () => {
  const withOld = runDoctor({ withOldCheckout: true });

  assert.match(
    withOld.stdout,
    /\.re-cinq\/lore.*\b(delet|remov)|\b(delet|remov).*\.re-cinq\/lore/i,
  );

  const withoutOld = runDoctor({ withOldCheckout: false });

  assert.doesNotMatch(
    withoutOld.stdout,
    /\.re-cinq\/lore.*\b(delet|remov)|\b(delet|remov).*\.re-cinq\/lore/i,
  );
});
