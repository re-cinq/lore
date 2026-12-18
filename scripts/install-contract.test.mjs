import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Drift detector: pins scripts/install.sh as a shim over the npx setup command,
// and the lore-doctor.sh contract.
const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "install.sh");
const script = readFileSync(scriptPath, "utf8");

// lore:validates specs/npx-install/spec.md#FR-015
test("runs the npx setup command and nothing else of the old install", () => {
  assert.match(
    script,
    /npx -y @re-cinq\/lore-mcp@latest setup "\$@"/,
    "install.sh hands everything to the published setup command",
  );
  assert.match(script, /command -v node/, "install.sh checks node is present");

  for (const gone of [
    /git clone/,
    /npm ci/,
    /npm run build/,
    /claude mcp add/,
    /\.re-cinq\/lore/,
  ]) {
    assert.doesNotMatch(script, gone, `install.sh must not mention ${gone}`);
  }
});

const doctorPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "lore-doctor.sh",
);

function runDoctor({
  env = {},
  claudeOk = true,
  httpCode = "200",
  health = "{}",
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "lore-doctor-"));
  const bin = join(home, "bin");

  mkdirSync(bin);
  const { LORE_TEST_SESSION: session, ...doctorEnv } = env;

  if (session) {
    mkdirSync(join(home, ".lore"));
    writeFileSync(
      join(home, ".lore", "session.json"),
      JSON.stringify({
        sessions: { [doctorEnv.LORE_API_URL]: { token: session } },
      }),
      { mode: 0o600 },
    );
  }
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };

  stub("claude", claudeOk ? "exit 0" : "exit 1");
  stub(
    "curl",
    `case "$*" in *"-w"*) printf '%s' "$STUB_HTTP_CODE";; *) printf '%s' "$STUB_HEALTH";; esac`,
  );
  stub("ssh", "exit 1");
  const result = spawnSync("bash", [doctorPath], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: home,
      GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
      GIT_CONFIG_SYSTEM: "/dev/null",
      STUB_HTTP_CODE: httpCode,
      STUB_HEALTH: health,
      ...doctorEnv,
    },
  });

  rmSync(home, { recursive: true, force: true });

  return { ...result, lines: result.stdout.trimEnd().split("\n") };
}

const fixtureToken = () => `fixture-${randomBytes(6).toString("hex")}`;
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const apiEnv = () => ({
  LORE_API_URL: "https://lore-api.example.test",
  LORE_TEST_SESSION: fixtureToken(),
});

test("lore-doctor fails, not 'optional', when the API URL and token are missing", () => {
  const { stdout, status } = runDoctor();

  assert.match(stdout, /✗ {2}Lore API URL configured/);
  assert.match(stdout, /✗ {2}Lore API token configured/);
  assert.doesNotMatch(stdout, /optional\)\n.*Task delegation/);
  assert.notEqual(status, 0);
});

test("lore-doctor checks lore-context is registered by running claude mcp get from HOME", () => {
  assert.match(
    readFileSync(doctorPath, "utf8"),
    /\(cd "\$HOME" && claude mcp get lore-context\)/,
  );
  assert.match(
    runDoctor({ claudeOk: true }).stdout,
    /✓ {2}lore-context MCP server registered/,
  );
  assert.match(
    runDoctor({ claudeOk: false }).stdout,
    /✗ {2}lore-context MCP server registered/,
  );
});

test("lore-doctor reports a rejected token separately from an outage", () => {
  const env = apiEnv();

  for (const httpCode of ["401", "403"]) {
    const { stdout } = runDoctor({ env, httpCode });

    assert.match(stdout, new RegExp(`token rejected \\(HTTP ${httpCode}\\)`));
    assert.doesNotMatch(stdout, /unreachable/);
  }
  const outage = runDoctor({ env, httpCode: "000" }).stdout;

  assert.match(outage, /Lore API unreachable/);
  assert.doesNotMatch(outage, /token rejected/);
  assert.match(
    runDoctor({ env, httpCode: "200" }).stdout,
    /Lore API accepts the token/,
  );
});

test("lore-doctor reads the URL and token from the environment before git config", () => {
  const { stdout } = runDoctor({ env: apiEnv() });

  assert.match(stdout, /✓ {2}Lore API URL configured/);
  assert.match(stdout, /✓ {2}Lore API token configured/);
});

test(
  "lore-doctor blames the token scope, not Vertex AI, when healthz has no embeddings key",
  { skip: !hasJq },
  () => {
    const env = apiEnv();
    const noKey = runDoctor({ env, health: '{"status":"ok"}' }).stdout;

    assert.match(noKey, /token lacks read scope/);
    assert.doesNotMatch(noKey, /Vertex AI/);
    const bad = runDoctor({
      env,
      health: '{"embeddings":{"consecutiveFailures":3}}',
    }).stdout;

    assert.match(bad, /cannot reach Vertex AI/);
    const good = runDoctor({
      env,
      health: '{"embeddings":{"consecutiveFailures":0}}',
    }).stdout;

    assert.match(good, /✓ {2}Embeddings healthy/);
  },
);

test(
  "lore-doctor says search is by keywords, and counts no failure, when the install configured no embedder",
  { skip: !hasJq },
  () => {
    const { stdout } = runDoctor({
      env: apiEnv(),
      health:
        '{"embeddings":{"consecutiveFailures":0,"configured":false,"mode":"keyword"}}',
    });

    assert.match(
      stdout,
      /○ {2}Embeddings not configured \(search is by keywords/,
    );
    assert.doesNotMatch(stdout, /Embeddings healthy|Embeddings unhealthy/);
  },
);

test("lore-doctor prints the Results line last", () => {
  const env = apiEnv();

  for (const httpCode of ["200", "401", "000"]) {
    const { lines } = runDoctor({ env, httpCode, health: '{"status":"ok"}' });

    assert.match(
      lines[lines.length - 1],
      /^\[lore\] Results: \d+ passed, \d+ failed$/,
    );
  }
});
