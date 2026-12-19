import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

/** Sends the answer; a stalled one sends its headers and the start of the body, then nothing more. */
function answer(res, { status, body, stall }) {
  if (stall) {
    res.writeHead(status, { "content-length": String(body.length + 100) });
    res.write(body);

    return;
  }
  res.writeHead(status).end(body);
}

/** Runs the smoke test against a local server whose /healthz gives the answers in turn, the last one for every later try. */
async function smokeAgainst(answers, env = {}) {
  let asked = 0;
  const server = createServer((_req, res) => {
    const {
      status = 200,
      body = "",
      afterMs = 0,
      stall = false,
    } = answers[Math.min(asked, answers.length - 1)];

    asked += 1;
    setTimeout(() => answer(res, { status, body, stall }), afterMs);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const out = [];
  const code = await new Promise((resolve) => {
    const child = spawn("bash", ["scripts/smoke-test.sh"], {
      env: {
        PATH: process.env.PATH,
        LORE_API_URL: `http://127.0.0.1:${server.address().port}`,
        SMOKE_HEALTH_PAUSE: "0",
        ...env,
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    child.stdout.on("data", (chunk) => out.push(chunk));
    child.on("close", resolve);
  });

  server.closeAllConnections();
  server.close();

  return { code, asked, stdout: Buffer.concat(out).toString("utf-8") };
}

const DB_DOWN = '{"status":"error","reason":"connection failed"}';

/** Runs the smoke test against a port nothing listens on. */
async function smokeAgainstClosedPort() {
  const server = createServer();

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  await new Promise((resolve) => server.close(resolve));
  const out = [];
  const code = await new Promise((resolve) => {
    const child = spawn("bash", ["scripts/smoke-test.sh"], {
      env: {
        PATH: process.env.PATH,
        LORE_API_URL: `http://127.0.0.1:${port}`,
        SMOKE_HEALTH_TRIES: "1",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    child.stdout.on("data", (chunk) => out.push(chunk));
    child.on("close", resolve);
  });

  return { code, stdout: Buffer.concat(out).toString("utf-8") };
}

test("a health check answered 503 fails the smoke test and names the status and the body", async () => {
  const { code, stdout } = await smokeAgainst([{ status: 503, body: DB_DOWN }]);

  assert.equal(code, 1);
  assert.match(stdout, /✗ healthz: HTTP 503 after [\d.]+s \{"status":"error"/);
});

test("a health check that does not answer within the 1 s wait fails as HTTP 000 after about 1 s, not as an empty line", async () => {
  const { code, stdout } = await smokeAgainst(
    [{ body: '{"status":"ok"}', afterMs: 3000 }],
    { SMOKE_HEALTH_WAIT: "1", SMOKE_HEALTH_TRIES: "1" },
  );

  assert.equal(code, 1);
  assert.match(
    stdout,
    /✗ healthz: HTTP 000 after 1\.\d+s \(curl exit 28\) <no body>/,
  );
});

test("a health check answered 200 degraded still fails, and says it was a 200", async () => {
  const { code, stdout } = await smokeAgainst([
    { body: '{"status":"degraded"}' },
  ]);

  assert.equal(code, 1);
  assert.match(
    stdout,
    /✗ healthz: HTTP 200 after [\d.]+s \{"status":"degraded"\}/,
  );
});

test("a health check that answers 503 twice and then ok passes on the third try, with a line for each try", async () => {
  const { code, asked, stdout } = await smokeAgainst([
    { status: 503, body: DB_DOWN },
    { status: 503, body: DB_DOWN },
    { body: '{"status":"ok"}' },
  ]);

  assert.deepEqual([code, asked], [0, 3]);
  assert.match(
    stdout,
    /try 1\/5: HTTP 503[^\n]*\n  try 2\/5: HTTP 503[^\n]*\n  try 3\/5: HTTP 200/,
  );
});

test("a body that says ok under a 503 does not pass the health check", async () => {
  const { code } = await smokeAgainst([
    { status: 503, body: '{"status":"ok"}' },
  ]);

  assert.equal(code, 1);
});

test("a refused connection fails the health check as HTTP 000 with no body, and its try line names curl exit 7", async () => {
  const { code, stdout } = await smokeAgainstClosedPort();

  assert.equal(code, 1);
  assert.match(
    stdout,
    /✗ healthz: HTTP 000 after [\d.]+s \(curl exit 7\) <no body>/,
  );
  assert.match(
    stdout,
    /try 1\/1: HTTP 000 after [\d.]+s \(curl exit 7\) <no body>/,
  );
});

test("each try prints its status, how long the answer took and the body", async () => {
  const { stdout } = await smokeAgainst([
    { status: 503, body: DB_DOWN, afterMs: 300 },
    { body: '{"status":"ok"}' },
  ]);

  const [, took] = stdout.match(
    /try 1\/5: HTTP 503 after ([\d.]+)s \{"status":"error","reason":"connection failed"\}\n {2}try 2\/5: HTTP 200 after [\d.]+s \{"status":"ok"\}/,
  );

  assert.ok(Number(took) >= 0.25, `took ${took}s, the answer came after 0.3 s`);
});

test("a check that fails every try with different answers names the last one, a 503 after a degraded 200", async () => {
  const { stdout } = await smokeAgainst(
    [{ body: '{"status":"degraded"}' }, { status: 503, body: DB_DOWN }],
    { SMOKE_HEALTH_TRIES: "2" },
  );

  assert.match(stdout, /✗ healthz: HTTP 503 after [\d.]+s \{"status":"error"/);
});

test("a 200 that says ok but stalls before its body is complete fails and names curl's timeout, exit 28", async () => {
  const { code, stdout } = await smokeAgainst(
    [{ body: '{"status":"ok"}', stall: true }],
    { SMOKE_HEALTH_WAIT: "1", SMOKE_HEALTH_TRIES: "1" },
  );

  assert.equal(code, 1);
  assert.match(stdout, /✗ healthz: HTTP 200 after 1\.\d+s \(curl exit 28\)/);
});

test("an ok body longer than 300 bytes passes, a try line shows only its first 300 bytes, and a failure line keeps the whole body", async () => {
  const problems = Array.from(
    { length: 12 },
    (_, i) => `model ${i} is not configured`,
  );
  const long = (status) => JSON.stringify({ status, llm: { problems } });
  const ok = await smokeAgainst([{ body: long("ok") }]);
  const degraded = await smokeAgainst([{ body: long("degraded") }], {
    SMOKE_HEALTH_TRIES: "1",
  });

  assert.equal(ok.code, 0);
  assert.match(degraded.stdout, /✗ healthz: [^\n]*model 11 is not configured/);
  assert.doesNotMatch(
    degraded.stdout,
    /try 1\/1: [^\n]*model 11 is not configured/,
  );
});

/** Runs the smoke test as a job that may ask for an identity token, against one local server that plays GitHub's token issuer (/oidc), /healthz and lore-api's routes; `version` gives the answers of GET /api/version in turn, the last one for every later try. */
async function smokeWithIdentity({ version, oidcStatus = 200, env = {} }) {
  const oidcStatuses = [oidcStatus].flat();

  const seen = { oidc: [], version: [], repoStatus: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://local");

    if (url.pathname === "/healthz") {
      res.end('{"status":"ok"}');
    } else if (url.pathname === "/oidc") {
      const status =
        oidcStatuses[Math.min(seen.oidc.length, oidcStatuses.length - 1)];

      seen.oidc.push(url.searchParams.get("audience"));
      res.writeHead(status).end('{"value":"run-token"}');
    } else if (url.pathname === "/api/version") {
      const {
        status = 200,
        body = "",
        drop = false,
      } = version[Math.min(seen.version.length, version.length - 1)];

      seen.version.push(req.headers.authorization ?? "");

      if (drop) {
        req.socket.destroy();

        return;
      }
      res.writeHead(status).end(body);
    } else {
      seen.repoStatus += 1;
      res.end('{"onboarded":true}');
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const out = [];
  const code = await new Promise((resolve) => {
    const child = spawn("bash", ["scripts/smoke-test.sh"], {
      env: {
        PATH: process.env.PATH,
        LORE_API_URL: apiUrl,
        ACTIONS_ID_TOKEN_REQUEST_URL: `${apiUrl}/oidc`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
        SMOKE_DB_PAUSE: "0",
        ...env,
      },
      stdio: ["ignore", "pipe", "ignore"],
    });

    child.stdout.on("data", (chunk) => out.push(chunk));
    child.on("close", resolve);
  });

  server.closeAllConnections();
  server.close();

  return { code, apiUrl, seen, stdout: Buffer.concat(out).toString("utf-8") };
}

const BUILD = { body: '{"build":"abc1234"}' };
const DB_ERROR = { status: 500, body: '{"error":"internal"}' };

test("without LORE_SMOKE_TOKEN, a job that may ask for an identity token checks the database by reading lore-api's build with that token, addressed to LORE_API_URL", async () => {
  const { code, apiUrl, seen, stdout } = await smokeWithIdentity({
    version: [BUILD],
  });

  assert.equal(code, 0);
  assert.deepEqual(seen, {
    oidc: [apiUrl],
    version: ["Bearer run-token"],
    repoStatus: 0,
  });
  assert.match(stdout, /try 1\/5: build abc1234\n {2}✓ database/);
  assert.doesNotMatch(stdout, /::warning::/);
});

test("a lore-api that answers the identity read with 500 on every try fails the smoke test and names the status", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [DB_ERROR],
  });

  assert.deepEqual([code, seen.version.length], [1, 5]);
  assert.match(stdout, /✗ database: [^\n]*\/api\/version \(HTTP 500\)/);
});

test("an identity read answered 500 twice and then with a build passes on the third try", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [DB_ERROR, DB_ERROR, BUILD],
  });

  assert.deepEqual([code, seen.version.length], [0, 3]);
  assert.match(stdout, /try 2\/5: [^\n]*HTTP 500[^\n]*\n {2}try 3\/5: build/);
});

test("a lore-api that refuses the identity token with 401 on every try warns that the database was not checked and does not fail the deploy", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [{ status: 401 }],
  });

  assert.deepEqual([code, seen.version.length], [0, 5]);
  assert.match(
    stdout,
    /::warning::The database behind lore-api was NOT checked: [^\n]*HTTP 401/,
  );
  assert.doesNotMatch(stdout, /✓ database/);
});

test("a 403 on the identity read stops after one try with the same warning", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [{ status: 403 }],
  });

  assert.deepEqual([code, seen.version.length], [0, 1]);
  assert.match(
    stdout,
    /::warning::The database behind lore-api was NOT checked/,
  );
});

test("when GitHub issues no identity token, warns that the database was not checked, asks lore-api nothing and does not fail the deploy", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [BUILD],
    oidcStatus: 503,
  });

  assert.deepEqual([code, seen.version, seen.oidc.length], [0, [], 5]);
  assert.match(
    stdout,
    /::warning::The database behind lore-api was NOT checked: [^\n]*GitHub issued no identity token/,
  );
});

test("with LORE_SMOKE_TOKEN the smoke test reads repo status and asks for no identity token", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [BUILD],
    env: { LORE_SMOKE_TOKEN: "smoke-token" },
  });

  assert.equal(code, 0);
  assert.deepEqual(seen, { oidc: [], version: [], repoStatus: 1 });
  assert.match(stdout, /✓ repo-status/);
});

test("one error from lore-api fails the smoke test whether GitHub issued no token before it or after it", async () => {
  const errorLast = await smokeWithIdentity({
    version: [DB_ERROR],
    oidcStatus: [503, 503, 503, 503, 200],
  });
  const errorFirst = await smokeWithIdentity({
    version: [DB_ERROR],
    oidcStatus: [200, 503],
  });

  assert.deepEqual([errorLast.code, errorLast.seen.version.length], [1, 1]);
  assert.deepEqual([errorFirst.code, errorFirst.seen.version.length], [1, 1]);
  assert.match(errorFirst.stdout, /✗ database: [^\n]*HTTP 500/);
});

test("without LORE_SMOKE_TOKEN and with no identity token to ask for, passes on health alone and warns that the repo-status check was not run", async () => {
  const { code, asked, stdout } = await smokeAgainst([
    { body: '{"status":"ok"}' },
  ]);

  assert.deepEqual([code, asked], [0, 1]);
  assert.match(
    stdout,
    /::warning::LORE_SMOKE_TOKEN is not set - the repo-status check \(the database behind lore-api\) was NOT run\n {2}- repo-status skipped/,
  );
});

test("a lore-api that drops the connection of the identity read on every try fails the smoke test as HTTP 000", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [{ drop: true }],
  });

  assert.deepEqual([code, seen.version.length], [1, 5]);
  assert.match(stdout, /✗ database: [^\n]*\/api\/version \(HTTP 000\)/);
});

test("a lore-api that answers the identity read with 200 and no build on every try fails the smoke test", async () => {
  const { code, seen, stdout } = await smokeWithIdentity({
    version: [{ body: "{}" }],
  });

  assert.deepEqual([code, seen.version.length], [1, 5]);
  assert.match(stdout, /✗ database: [^\n]*names no build for lore-api/);
});

test("one error from lore-api fails the smoke test whether lore-api refused the token before it or after it", async () => {
  const refused = { status: 401 };
  const errorLast = await smokeWithIdentity({
    version: [refused, refused, refused, refused, DB_ERROR],
  });
  const errorFirst = await smokeWithIdentity({
    version: [DB_ERROR, refused],
  });

  assert.deepEqual([errorLast.code, errorLast.seen.version.length], [1, 5]);
  assert.deepEqual([errorFirst.code, errorFirst.seen.version.length], [1, 5]);
  assert.match(errorFirst.stdout, /✗ database: [^\n]*HTTP 500/);
  assert.doesNotMatch(errorFirst.stdout, /::warning::/);
});
