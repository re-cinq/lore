// Refusal tests for the pairing-session lookup of lore-doctor.sh and
// lore-status-cache.sh (FR-359): a session the API rejects, a session stored
// for another Lore API, and a symlinked ~/.lore/session.json must never let
// the script through, nor send a token to an API it was not issued for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const doctorScriptPath = join(scriptsDir, "lore-doctor.sh");
const statusCacheScriptPath = join(scriptsDir, "lore-status-cache.sh");

function execAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, opts, (error, stdout, stderr) => {
      const code =
        error && typeof error.code === "number" ? error.code : error ? 1 : 0;

      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function writeStub(binDir, name, lines) {
  const target = join(binDir, name);
  const body = Array.isArray(lines) ? lines.join(NL) : lines;

  writeFileSync(target, `#!/bin/sh${NL}${body}${NL}`);
  chmodSync(target, 0o755);
}

function makeSandbox(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const loreDir = join(home, ".re-cinq", "lore");
  const gitConfig = join(home, ".gitconfig");

  mkdirSync(join(home, ".lore"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(loreDir, { recursive: true });
  // No OS credential store answers: only ~/.lore/session.json can hold a session.
  writeStub(bin, "secret-tool", "exit 1");

  const env = {
    HOME: home,
    PATH: [
      bin,
      dirname(process.execPath),
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ].join(":"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_SYSTEM: "/dev/null",
  };

  return { root, home, bin, loreDir, gitConfig, env };
}

function seedDoctorEnvironment({ home, bin }) {
  const skillBody = `# help${NL}`;

  mkdirSync(join(home, ".claude", "skills", "lore-help"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "skills", "lore-help", "SKILL.md"),
    skillBody,
  );
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [{ command: join(home, ".lore", "bin", "hook.sh") }],
      },
    }),
  );

  mkdirSync(join(home, ".lore", "bin"), { recursive: true });
  writeFileSync(join(home, ".lore", "bin", "lore-mcp"), "");
  writeFileSync(
    join(home, ".lore", "installed.json"),
    JSON.stringify({
      version: "1.0.0",
      skills: ["lore-help"],
      digests: {
        "lore-help": createHash("sha256")
          .update("SKILL.md\0")
          .update(skillBody)
          .digest("hex"),
      },
    }),
  );
  writeFileSync(
    join(home, ".lore", "agent-id"),
    `11111111-1111-1111-1111-111111111111${NL}`,
  );

  writeStub(bin, "claude", "exit 0");
  writeStub(bin, "specify", "exit 0");
  writeStub(bin, "npm", [
    'case " $* " in',
    '  *" view "*) echo "1.0.0" ;;',
    '  *) echo "undefined" ;;',
    "esac",
  ]);
  writeStub(
    bin,
    "ssh",
    'echo "Hi! You have successfully authenticated" >&2; exit 1',
  );
}

function writeSessions(home, sessions) {
  writeFileSync(
    join(home, ".lore", "session.json"),
    JSON.stringify({ sessions }),
    { mode: 0o600 },
  );
}

async function startFakeLoreApi({ activeToken, repoStatusBody = null }) {
  const requests = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? null;
    const url = req.url ?? "/";

    requests.push({ url, authorization: auth });

    if (auth !== `Bearer ${activeToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));

      return;
    }

    res.writeHead(200, { "content-type": "application/json" });

    if (url === "/healthz") {
      res.end(JSON.stringify({ embeddings: { consecutiveFailures: 0 } }));
    } else if (url.startsWith("/api/repo-status")) {
      res.end(JSON.stringify(repoStatusBody ?? { onboarded: true }));
    } else {
      res.end(JSON.stringify({}));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  assert.ok(address && typeof address === "object");

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function makeRepo(root, env, gitConfig, apiUrl, label) {
  const repoSlug = `acme/${label}-${process.pid}-${Date.now()}`;
  const repoDir = join(root, "repo");
  const cachePath = `/tmp/lore-status-${createHash("md5").update(repoSlug).digest("hex")}.json`;

  mkdirSync(repoDir, { recursive: true });
  await execAsync("git", ["init"], { cwd: repoDir, env });
  await execAsync(
    "git",
    ["remote", "add", "origin", `https://github.com/${repoSlug}.git`],
    { cwd: repoDir, env },
  );
  await execAsync(
    "git",
    ["config", "--file", gitConfig, "lore.api-url", apiUrl],
    { env },
  );

  return { repoSlug, repoDir, cachePath };
}

test("lore-doctor.sh fails when the Lore API rejects the stored session", async () => {
  const sandbox = makeSandbox("lore-doctor-rejected-");
  const api = await startFakeLoreApi({ activeToken: "the-real-session" });

  try {
    seedDoctorEnvironment(sandbox);
    writeSessions(sandbox.home, { [api.url]: { token: "made-up-session" } });

    const run = await execAsync("bash", [doctorScriptPath], {
      env: { ...sandbox.env, LORE_API_URL: api.url },
    });

    assert.ok(
      api.requests.some((r) => r.authorization === "Bearer made-up-session"),
      "lore-doctor.sh should have presented the stored session",
    );
    assert.match(run.stdout, /Lore API token rejected \(HTTP 401\)/);
    assert.doesNotMatch(run.stdout, /Embeddings healthy/);
    assert.notEqual(run.code, 0, "a rejected session must fail lore-doctor");
  } finally {
    await api.close();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test("lore-doctor.sh never sends a session stored for another Lore API", async () => {
  const sandbox = makeSandbox("lore-doctor-other-api-");
  const api = await startFakeLoreApi({ activeToken: "other-api-session" });

  try {
    seedDoctorEnvironment(sandbox);
    writeSessions(sandbox.home, {
      "https://other-lore.example.test": { token: "other-api-session" },
    });

    const run = await execAsync("bash", [doctorScriptPath], {
      env: { ...sandbox.env, LORE_API_URL: api.url },
    });

    assert.equal(
      api.requests.some((r) => r.authorization === "Bearer other-api-session"),
      false,
      "a session issued for another Lore API must not be sent",
    );
    assert.match(run.stdout, /✗ {2}Lore API token configured/);
    assert.notEqual(run.code, 0);
  } finally {
    await api.close();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test("lore-doctor.sh and lore-status-cache.sh ignore a symlinked ~/.lore/session.json", async () => {
  const sandbox = makeSandbox("lore-session-symlink-");
  const api = await startFakeLoreApi({ activeToken: "planted-session" });
  let cachePath = null;

  try {
    seedDoctorEnvironment(sandbox);

    const planted = join(sandbox.root, "planted-session.json");

    writeFileSync(
      planted,
      JSON.stringify({ sessions: { [api.url]: { token: "planted-session" } } }),
      { mode: 0o600 },
    );
    symlinkSync(planted, join(sandbox.home, ".lore", "session.json"));

    const doctorRun = await execAsync("bash", [doctorScriptPath], {
      env: { ...sandbox.env, LORE_API_URL: api.url },
    });

    assert.notEqual(doctorRun.code, 0);
    assert.match(doctorRun.stdout, /✗ {2}Lore API token configured/);

    const repo = await makeRepo(
      sandbox.root,
      sandbox.env,
      sandbox.gitConfig,
      api.url,
      "symlink",
    );

    cachePath = repo.cachePath;

    const statusRun = await execAsync("bash", [statusCacheScriptPath], {
      cwd: repo.repoDir,
      env: sandbox.env,
    });

    assert.equal(statusRun.code, 0, statusRun.stderr);
    assert.equal(
      api.requests.some((r) => r.authorization === "Bearer planted-session"),
      false,
      "a symlinked session.json must not be read",
    );
    assert.equal(JSON.parse(readFileSync(cachePath, "utf8")).onboarded, false);
  } finally {
    if (cachePath && existsSync(cachePath)) {
      rmSync(cachePath, { force: true });
    }

    await api.close();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test("lore-status-cache.sh writes the unauthenticated cache when the Lore API rejects the stored session", async () => {
  const sandbox = makeSandbox("lore-status-rejected-");
  const api = await startFakeLoreApi({
    activeToken: "the-real-session",
    repoStatusBody: { onboarded: true, memories: 42 },
  });
  let cachePath = null;

  try {
    const repo = await makeRepo(
      sandbox.root,
      sandbox.env,
      sandbox.gitConfig,
      api.url,
      "rejected",
    );

    cachePath = repo.cachePath;
    writeSessions(sandbox.home, { [api.url]: { token: "made-up-session" } });

    const run = await execAsync("bash", [statusCacheScriptPath], {
      cwd: repo.repoDir,
      env: sandbox.env,
    });

    assert.equal(run.code, 0, run.stderr);
    assert.ok(
      api.requests.some(
        (r) =>
          r.url.startsWith("/api/repo-status") &&
          r.authorization === "Bearer made-up-session",
      ),
      "lore-status-cache.sh should have presented the stored session",
    );

    const cache = JSON.parse(readFileSync(cachePath, "utf8"));

    assert.equal(cache.onboarded, false);
    assert.equal(cache.memories, undefined);
  } finally {
    if (cachePath && existsSync(cachePath)) {
      rmSync(cachePath, { force: true });
    }

    await api.close();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

test("lore-status-cache.sh never sends a session stored for another Lore API", async () => {
  const sandbox = makeSandbox("lore-status-other-api-");
  const api = await startFakeLoreApi({
    activeToken: "other-api-session",
    repoStatusBody: { onboarded: true, memories: 42 },
  });
  let cachePath = null;

  try {
    const repo = await makeRepo(
      sandbox.root,
      sandbox.env,
      sandbox.gitConfig,
      api.url,
      "other-api",
    );

    cachePath = repo.cachePath;
    writeSessions(sandbox.home, {
      "https://other-lore.example.test": { token: "other-api-session" },
    });

    const run = await execAsync("bash", [statusCacheScriptPath], {
      cwd: repo.repoDir,
      env: sandbox.env,
    });

    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      api.requests.some((r) => r.authorization === "Bearer other-api-session"),
      false,
      "a session issued for another Lore API must not be sent",
    );
    assert.equal(JSON.parse(readFileSync(cachePath, "utf8")).onboarded, false);
  } finally {
    if (cachePath && existsSync(cachePath)) {
      rmSync(cachePath, { force: true });
    }

    await api.close();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});
