import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

const workflow = (path) => parse(readFileSync(path, "utf-8"));

function stepRunning(path, run) {
  const { jobs } = workflow(path);
  const steps = Object.values(jobs).flatMap((job) => job.steps ?? []);

  return steps.find((step) => String(step.run ?? "").includes(run));
}

const stepEnv = (path, run) => stepRunning(path, run)?.env;

const stepRun = (path, run) => stepRunning(path, run).run;

// Runs a step's script with only the given environment: no ACTIONS_ID_TOKEN_REQUEST_URL unless the test passes one.
async function bash(script, env) {
  const out = [];
  const code = await new Promise((resolve) => {
    const child = spawn("bash", ["-c", script], {
      env: { PATH: process.env.PATH, ...env },
      stdio: ["ignore", "pipe", "ignore"],
    });

    child.stdout.on("data", (chunk) => out.push(chunk));
    child.on("close", resolve);
  });

  return { code, stdout: Buffer.concat(out).toString("utf-8") };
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

test("the smoke test without LORE_SMOKE_TOKEN passes on health alone and never sends LORE_INGEST_TOKEN", async () => {
  assert.deepEqual(
    await smokeAgainstLore({ LORE_INGEST_TOKEN: "shared-token" }),
    { code: 0, repoStatusAuth: [] },
  );
});

test("the UI and API builds hand their smoke test LORE_SMOKE_TOKEN and no other credential", () => {
  for (const path of [
    ".github/workflows/build-ui.yml",
    ".github/workflows/build-lore-api.yml",
  ]) {
    assert.deepEqual(
      stepEnv(path, "scripts/smoke-test.sh"),
      {
        LORE_API_URL: "${{ vars.LORE_API_URL }}",
        LORE_SMOKE_TOKEN: "${{ secrets.LORE_SMOKE_TOKEN }}",
      },
      path,
    );
  }
});

test("the API build's rollout check and failure report may ask GitHub for the run's identity token and get lore-api's URL and no LORE_SMOKE_TOKEN, while the stations and gateway builds still hand theirs the token", () => {
  const tokenOf = (workflow, script) =>
    stepEnv(`${WORKFLOWS}/${workflow}`, script).LORE_SMOKE_TOKEN;
  const secret = "${{ secrets.LORE_SMOKE_TOKEN }}";
  const { jobs } = workflow(`${WORKFLOWS}/build-lore-api.yml`);

  assert.deepEqual(
    stepEnv(`${WORKFLOWS}/build-lore-api.yml`, "verify-live-build.sh"),
    { LORE_API_URL: "${{ vars.LORE_API_URL }}", VERIFY_UNREADABLE: "warn" },
  );
  assert.deepEqual(
    [jobs.verify.permissions, jobs["report-failure"].permissions],
    [
      { contents: "read", "id-token": "write" },
      { contents: "read", issues: "write", "id-token": "write" },
    ],
  );

  for (const script of ["ci/verify-live-build.sh", "ci/live-build.sh"]) {
    assert.deepEqual(
      [
        tokenOf("build-lore-api.yml", script),
        tokenOf("build-stations.yml", script),
        tokenOf("build-mcp-server.yml", script),
      ],
      [undefined, secret, secret],
      script,
    );
  }
});

test("no workflow of this repository reads the LORE_INGEST_TOKEN secret", () => {
  const readers = readdirSync(WORKFLOWS).filter((file) =>
    /secrets\.LORE_INGEST_TOKEN/.test(
      readFileSync(`${WORKFLOWS}/${file}`, "utf-8"),
    ),
  );

  assert.deepEqual(readers, []);
});

test("the test report posts with an identity token: id-token write for the workflow, LORE_CI_AUTH identity on the step", () => {
  const path = `${WORKFLOWS}/lore-tests.yml`;

  assert.deepEqual(workflow(path).permissions, {
    contents: "read",
    "id-token": "write",
  });
  assert.equal(
    stepEnv(path, "./lore-code-trace --post")?.LORE_CI_AUTH,
    "identity",
  );
});

test("the spec-link check and the draft test selection of pr-checks each grant id-token write and run the binary with LORE_CI_AUTH identity", () => {
  const path = `${WORKFLOWS}/pr-checks.yml`;
  const { jobs } = workflow(path);

  for (const [job, run] of [
    ["spec-links", "./lore-code-trace links"],
    ["affected", "./lore-code-trace affected"],
  ]) {
    assert.deepEqual(
      jobs[job].permissions,
      { contents: "read", "id-token": "write" },
      job,
    );
    assert.equal(stepEnv(path, run)?.LORE_CI_AUTH, "identity", job);
  }
});

test("the spec-link step of a run GitHub offers no identity token warns that links were not checked, passes, and never runs the binary", async () => {
  const run = stepRun(`${WORKFLOWS}/pr-checks.yml`, "./lore-code-trace links");
  const { code, stdout } = await bash(run, { LORE_CI_AUTH: "identity" });

  assert.equal(code, 0);
  assert.match(stdout, /^::warning::.*spec links were NOT checked/);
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

test("the API build's smoke job may ask GitHub for the run's identity token, the UI build's may not", () => {
  const permissionsOf = (file) =>
    workflow(`${WORKFLOWS}/${file}`).jobs.smoke.permissions;

  assert.deepEqual(
    [permissionsOf("build-lore-api.yml"), permissionsOf("build-ui.yml")],
    [{ contents: "read", "id-token": "write" }, undefined],
  );
});
