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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const installScriptPath = join(scriptsDir, "install.sh");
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

function makeSandboxEnv(root, { pathPrefix = [] } = {}) {
  const home = join(root, "home");
  const bin = join(root, "bin");
  const loreDir = join(home, ".re-cinq", "lore");
  const gitConfig = join(home, ".gitconfig");

  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(loreDir, { recursive: true });

  const pathEntries = [
    ...pathPrefix,
    bin,
    dirname(process.execPath),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];

  const env = {
    HOME: home,
    PATH: pathEntries.join(":"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_SYSTEM: "/dev/null",
  };

  return { home, bin, loreDir, gitConfig, env };
}

async function readGitConfig(gitConfig, key, env) {
  const res = await execAsync(
    "git",
    ["config", "--file", gitConfig, "--get", key],
    { env },
  );

  return res.code === 0 ? res.stdout.trim() : null;
}

async function setGitConfig(gitConfig, key, value, env) {
  const res = await execAsync(
    "git",
    ["config", "--file", gitConfig, key, value],
    { env },
  );

  assert.equal(res.code, 0, `git config set ${key} failed: ${res.stderr}`);
}

async function startFakeLoreApi({ activeToken, repoStatusBody = null } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? null;
    const url = req.url ?? "/";

    requests.push({ method: req.method ?? "GET", url, authorization: auth });

    if (url === "/api/auth/pairings/available") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ available: true }));

      return;
    }

    if (!activeToken || auth !== `Bearer ${activeToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));

      return;
    }

    if (url === "/api/auth/me") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ login: "alice" }));

      return;
    }

    if (url === "/api/agent-stats") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({}));

      return;
    }

    if (url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ embeddings: { consecutiveFailures: 0 } }));

      return;
    }

    if (url === "/api/versions") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          latest: { build: "abc1234" },
          lore: {},
          floor: {},
          database: {},
          agentImage: null,
        }),
      );

      return;
    }

    if (url.startsWith("/api/repo-status")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(repoStatusBody ?? { onboarded: true }));

      return;
    }

    res.writeHead(404);
    res.end();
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

function seedMinimalLoreCheckout(loreDir) {
  mkdirSync(join(loreDir, "node_modules"), { recursive: true });
  mkdirSync(join(loreDir, "scripts"), { recursive: true });
  mkdirSync(join(loreDir, ".claude", "skills", "lore-help"), {
    recursive: true,
  });
  writeFileSync(
    join(loreDir, ".claude", "skills", "lore-help", "SKILL.md"),
    `# help${NL}`,
  );
  writeFileSync(join(loreDir, "package-lock.json"), "{}");
  writeFileSync(join(loreDir, "node_modules", ".package-lock.json"), "{}");

  const past = new Date(Date.now() - 10_000);
  const future = new Date(Date.now() + 10_000);

  utimesSync(join(loreDir, "package-lock.json"), past, past);
  utimesSync(
    join(loreDir, "node_modules", ".package-lock.json"),
    future,
    future,
  );

  writeStub(join(loreDir, "scripts"), "lore-vscode-install.sh", "exit 0");
  writeFileSync(
    join(loreDir, "scripts", "lore-merge-settings.js"),
    `process.exit(0);${NL}`,
  );
  writeStub(join(loreDir, "scripts"), "lore-doctor.sh", "exit 0");
}

function seedDoctorEnvironment({ home, bin, loreDir }) {
  mkdirSync(join(loreDir, "apps", "mcp-server", "dist"), { recursive: true });
  writeFileSync(join(loreDir, "apps", "mcp-server", "dist", "index.js"), "");
  mkdirSync(join(loreDir, ".claude", "skills", "lore-help"), {
    recursive: true,
  });
  writeFileSync(
    join(loreDir, ".claude", "skills", "lore-help", "SKILL.md"),
    `# help${NL}`,
  );

  mkdirSync(join(home, ".claude", "skills", "lore-help"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "skills", "lore-help", "SKILL.md"),
    `# help${NL}`,
  );
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({ hooks: { SessionStart: [{ command: "re-cinq/lore" }] } }),
  );

  mkdirSync(join(home, ".lore"), { recursive: true });
  writeFileSync(
    join(home, ".lore", "agent-id"),
    `11111111-1111-1111-1111-111111111111${NL}`,
  );

  writeStub(bin, "claude", "exit 0");
  writeStub(bin, "specify", "exit 0");
  writeStub(
    bin,
    "ssh",
    'echo "Hi! You have successfully authenticated" >&2; exit 1',
  );
}

test("install.sh installs without a token, never tells the person to read lore-ingest-token, and never writes lore.ingest-token to git config", async () => {
  const root = mkdtempSync(join(tmpdir(), "lore-install-fr358-"));

  try {
    const { home, bin, loreDir, gitConfig, env } = makeSandboxEnv(root);
    const claudeLog = join(home, "claude-calls.log");

    seedMinimalLoreCheckout(loreDir);
    writeStub(bin, "npm", "exit 0");
    writeStub(bin, "specify", "exit 0");
    writeStub(bin, "agentdb", "exit 0");
    writeStub(bin, "uuidgen", 'echo "11111111-1111-1111-1111-111111111111"');
    writeStub(bin, "claude", [`echo "$*" >> "${claudeLog}"`, "exit 0"]);

    const noTokenRun = await execAsync("bash", [installScriptPath], {
      env: { ...env, LORE_API_URL: "https://lore-api.example.test" },
    });
    const combinedOutput = `${noTokenRun.stdout}${NL}${noTokenRun.stderr}`;

    assert.equal(
      noTokenRun.code,
      0,
      `install.sh should succeed without LORE_INGEST_TOKEN; got exit ${noTokenRun.code}:${NL}${combinedOutput}`,
    );
    assert.doesNotMatch(combinedOutput, /lore-ingest-token/i);
    assert.doesNotMatch(combinedOutput, /kubectl get secret/i);
    assert.equal(
      await readGitConfig(gitConfig, "lore.api-url", env),
      "https://lore-api.example.test",
    );
    assert.equal(
      await readGitConfig(gitConfig, "lore.ingest-token", env),
      null,
      "install.sh must not write lore.ingest-token to git config",
    );

    const claudeCalls = readFileSync(claudeLog, "utf8");

    assert.match(claudeCalls, /mcp add -s user .*lore-context/);

    const envTokenRun = await execAsync("bash", [installScriptPath], {
      env: {
        ...env,
        LORE_API_URL: "https://lore-api.example.test",
        LORE_INGEST_TOKEN: "legacy-token-should-not-persist",
      },
    });

    assert.equal(envTokenRun.code, 0);
    assert.equal(
      await readGitConfig(gitConfig, "lore.ingest-token", env),
      null,
      "install.sh must not write lore.ingest-token to git config even when LORE_INGEST_TOKEN is set",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-doctor.sh authenticates with the stored pairing session and ignores lore.ingest-token", async () => {
  const root = mkdtempSync(join(tmpdir(), "lore-doctor-fr359-"));
  const api = await startFakeLoreApi({ activeToken: "session-from-keychain" });

  try {
    const { home, bin, loreDir, gitConfig, env } = makeSandboxEnv(root);

    seedDoctorEnvironment({ home, bin, loreDir });
    writeStub(bin, "secret-tool", [
      `if [ "$1" = "lookup" ] && [ "$2" = "service" ] && [ "$3" = "lore-session" ] && [ "$4" = "account" ] && [ "$5" = "${api.url}" ]; then`,
      '  echo "session-from-keychain"',
      "  exit 0",
      "fi",
      "exit 1",
    ]);

    const keychainRun = await execAsync("bash", [doctorScriptPath], {
      env: { ...env, LORE_API_URL: api.url },
    });

    assert.equal(
      keychainRun.code,
      0,
      `lore-doctor.sh should succeed using OS credential store session:${NL}${keychainRun.stdout}${NL}${keychainRun.stderr}`,
    );
    assert.ok(
      api.requests.some(
        (r) =>
          r.url !== "/api/auth/pairings/available" &&
          r.authorization === "Bearer session-from-keychain",
      ),
      "lore-doctor.sh should send the keychain session token",
    );

    api.requests.length = 0;

    const api2 = await startFakeLoreApi({ activeToken: "session-from-file" });

    try {
      writeStub(bin, "secret-tool", "exit 1");
      const sessionFile = join(home, ".lore", "session.json");

      writeFileSync(
        sessionFile,
        JSON.stringify({
          sessions: { [api2.url]: { token: "session-from-file" } },
        }),
        { mode: 0o600 },
      );
      await setGitConfig(
        gitConfig,
        "lore.ingest-token",
        "legacy-git-token",
        env,
      );

      const fileRun = await execAsync("bash", [doctorScriptPath], {
        env: { ...env, LORE_API_URL: api2.url },
      });

      assert.equal(
        fileRun.code,
        0,
        `lore-doctor.sh should fall back to ~/.lore/session.json:${NL}${fileRun.stdout}${NL}${fileRun.stderr}`,
      );
      assert.ok(
        api2.requests.some(
          (r) =>
            r.url !== "/api/auth/pairings/available" &&
            r.authorization === "Bearer session-from-file",
        ),
        "lore-doctor.sh should send the session.json token",
      );
      assert.equal(
        api2.requests.some(
          (r) => r.authorization === "Bearer legacy-git-token",
        ),
        false,
        "lore-doctor.sh must not send git config lore.ingest-token",
      );

      api2.requests.length = 0;
      rmSync(sessionFile);

      const unauthenticatedRun = await execAsync("bash", [doctorScriptPath], {
        env: { ...env, LORE_API_URL: api2.url },
      });

      assert.notEqual(
        unauthenticatedRun.code,
        0,
        "lore-doctor.sh must fail when no session exists, even if lore.ingest-token is in git config",
      );
      assert.equal(
        api2.requests.some(
          (r) => r.authorization === "Bearer legacy-git-token",
        ),
        false,
        "lore-doctor.sh must not read lore.ingest-token when no session exists",
      );
    } finally {
      await api2.close();
    }
  } finally {
    await api.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("lore-status-cache.sh authenticates with the stored pairing session and ignores lore.ingest-token", async () => {
  const root = mkdtempSync(join(tmpdir(), "lore-status-fr359-"));
  const repoSlug = `acme/status-cache-test-${process.pid}`;
  const repoHash = createHash("md5").update(repoSlug).digest("hex");
  const cachePath = `/tmp/lore-status-${repoHash}.json`;
  const api = await startFakeLoreApi({
    activeToken: "session-from-keychain",
    repoStatusBody: { repo: repoSlug, onboarded: true, memories: 7 },
  });

  try {
    const { home, bin, gitConfig, env } = makeSandboxEnv(root);
    const repoDir = join(root, "repo");

    mkdirSync(repoDir, { recursive: true });
    await execAsync("git", ["init"], { cwd: repoDir, env });
    await execAsync(
      "git",
      ["remote", "add", "origin", `https://github.com/${repoSlug}.git`],
      { cwd: repoDir, env },
    );

    await setGitConfig(gitConfig, "lore.api-url", api.url, env);
    await setGitConfig(gitConfig, "lore.ingest-token", "legacy-git-token", env);

    writeStub(bin, "secret-tool", [
      `if [ "$1" = "lookup" ] && [ "$2" = "service" ] && [ "$3" = "lore-session" ] && [ "$4" = "account" ] && [ "$5" = "${api.url}" ]; then`,
      '  echo "session-from-keychain"',
      "  exit 0",
      "fi",
      "exit 1",
    ]);

    const keychainRun = await execAsync("bash", [statusCacheScriptPath], {
      cwd: repoDir,
      env,
    });

    assert.equal(keychainRun.code, 0, keychainRun.stderr);
    assert.ok(
      api.requests.some(
        (r) =>
          r.url.startsWith("/api/repo-status") &&
          r.authorization === "Bearer session-from-keychain",
      ),
      "lore-status-cache.sh should authenticate using the OS credential store session",
    );
    assert.equal(
      api.requests.some((r) => r.authorization === "Bearer legacy-git-token"),
      false,
      "lore-status-cache.sh must not send lore.ingest-token",
    );
    assert.equal(JSON.parse(readFileSync(cachePath, "utf8")).onboarded, true);

    const api2 = await startFakeLoreApi({
      activeToken: "session-from-file",
      repoStatusBody: { repo: repoSlug, onboarded: true, memories: 9 },
    });

    try {
      await setGitConfig(gitConfig, "lore.api-url", api2.url, env);
      writeStub(bin, "secret-tool", "exit 1");
      mkdirSync(join(home, ".lore"), { recursive: true });
      const sessionFile = join(home, ".lore", "session.json");

      writeFileSync(
        sessionFile,
        JSON.stringify({
          sessions: { [api2.url]: { token: "session-from-file" } },
        }),
        { mode: 0o600 },
      );

      const fileRun = await execAsync("bash", [statusCacheScriptPath], {
        cwd: repoDir,
        env,
      });

      assert.equal(fileRun.code, 0, fileRun.stderr);
      assert.ok(
        api2.requests.some(
          (r) =>
            r.url.startsWith("/api/repo-status") &&
            r.authorization === "Bearer session-from-file",
        ),
        "lore-status-cache.sh should fall back to ~/.lore/session.json",
      );
      assert.equal(
        api2.requests.some(
          (r) => r.authorization === "Bearer legacy-git-token",
        ),
        false,
        "lore-status-cache.sh must not send lore.ingest-token when using session.json",
      );
      assert.equal(JSON.parse(readFileSync(cachePath, "utf8")).memories, 9);

      api2.requests.length = 0;
      rmSync(sessionFile);

      const noSessionRun = await execAsync("bash", [statusCacheScriptPath], {
        cwd: repoDir,
        env,
      });

      assert.equal(noSessionRun.code, 0, noSessionRun.stderr);
      assert.equal(
        api2.requests.some(
          (r) => r.authorization === "Bearer legacy-git-token",
        ),
        false,
        "lore-status-cache.sh must not fall back to git config lore.ingest-token",
      );
      assert.equal(
        JSON.parse(readFileSync(cachePath, "utf8")).onboarded,
        false,
      );
    } finally {
      await api2.close();
    }
  } finally {
    if (existsSync(cachePath)) {
      rmSync(cachePath, { force: true });
    }

    await api.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Connect Claude Code page's setup steps name no token to copy into git config and point to lore_sign_in", () => {
  const page = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "website/src/content/docs/use/connect-claude-code.md",
    ),
    "utf8",
  );

  assert.doesNotMatch(page, /lore\.ingest-token/);
  assert.doesNotMatch(page, /lore-ingest-token/);
  assert.match(page, /lore_sign_in/);
});
