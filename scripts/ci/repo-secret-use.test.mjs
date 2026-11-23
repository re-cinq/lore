import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { parse } from "yaml";

const workflow = (path) => parse(readFileSync(path, "utf-8"));

function stepEnv(path, run) {
  const { jobs } = workflow(path);
  const steps = Object.values(jobs).flatMap((job) => job.steps ?? []);

  return steps.find((step) => String(step.run ?? "").includes(run))?.env;
}

async function smokeAgainstLore(env) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization ?? "");
    res.setHeader("content-type", "application/json");
    res.end(
      req.url === "/healthz"
        ? JSON.stringify({ status: "ok" })
        : JSON.stringify({ onboarded: true }),
    );
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const code = await new Promise((resolve) => {
    const child = spawn("bash", ["scripts/smoke-test.sh"], {
      env: { PATH: process.env.PATH, LORE_API_URL: apiUrl, ...env },
      stdio: "ignore",
    });

    child.on("exit", resolve);
  });

  server.close();

  return { code, repoStatusAuth: seen.filter(Boolean) };
}

test("the smoke test reads repo status with its own LORE_SMOKE_TOKEN, not the repository's CI key", async () => {
  assert.deepEqual(
    await smokeAgainstLore({
      LORE_SMOKE_TOKEN: "smoke-token",
      LORE_INGEST_TOKEN: "repo-ci-key",
    }),
    { code: 0, repoStatusAuth: ["Bearer smoke-token"] },
  );
});

test("the smoke test falls back to LORE_INGEST_TOKEN until LORE_SMOKE_TOKEN is set", async () => {
  assert.deepEqual(
    await smokeAgainstLore({ LORE_INGEST_TOKEN: "shared-token" }),
    { code: 0, repoStatusAuth: ["Bearer shared-token"] },
  );
});

test("the UI and API builds hand their smoke test the LORE_SMOKE_TOKEN secret", () => {
  for (const path of [
    ".github/workflows/build-ui.yml",
    ".github/workflows/build-lore-api.yml",
  ]) {
    assert.equal(
      stepEnv(path, "scripts/smoke-test.sh")?.LORE_SMOKE_TOKEN,
      "${{ secrets.LORE_SMOKE_TOKEN }}",
      path,
    );
  }
});

test("the onboard workflow calls /api/onboard with LORE_ADMIN_TOKEN and never reads the LORE_INGEST_TOKEN secret", () => {
  const path = ".github/workflows/onboard-repo.yml";

  assert.deepEqual(Object.keys(stepEnv(path, "/api/onboard")), [
    "LORE_ADMIN_TOKEN",
    "LORE_API_URL",
  ]);
  assert.doesNotMatch(
    readFileSync(path, "utf-8"),
    /secrets\.LORE_INGEST_TOKEN/,
  );
});
