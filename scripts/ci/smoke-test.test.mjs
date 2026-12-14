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
    { status: 503, body: DB_DOWN, afterMs: 200 },
    { body: '{"status":"ok"}' },
  ]);

  const [, took] = stdout.match(
    /try 1\/5: HTTP 503 after ([\d.]+)s \{"status":"error","reason":"connection failed"\}\n {2}try 2\/5: HTTP 200 after [\d.]+s \{"status":"ok"\}/,
  );

  assert.ok(Number(took) >= 0.2, `took ${took}s, the answer came after 0.2 s`);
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
