import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("lore-review-pr.mjs", import.meta.url));

async function runAgainstRegistry(status, body, extraEnv = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.headers);
    response.statusCode = status;
    response.end(JSON.stringify(body));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    return await exec(
      process.execPath,
      [
        script,
        "--repo",
        "owner-org/pilot",
        "--pr",
        "1",
        "--head",
        "a".repeat(40),
      ],
      {
        env: {
          PATH: process.env.PATH,
          LORE_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_APP_ID: "1",
          GITHUB_APP_PRIVATE_KEY: "unused",
          GITHUB_APP_INSTALLATION_ID: "999",
          ...extraEnv,
        },
      },
    ).then(
      () => ({ code: 0, stderr: "", requests }),
      (error) => ({
        code: error.code,
        stderr: String(error.stderr),
        requests,
      }),
    );
  } finally {
    server.close();
  }
}

// lore:validates github-decides-repo-access#installation-routing-for-every-workflow
test("refuses a suspended owner installation instead of using GITHUB_APP_INSTALLATION_ID", async () => {
  const { code, stderr } = await runAgainstRegistry(200, [
    {
      account_login: "owner-org",
      installation_id: 5,
      suspended_at: "2026-01-01T00:00:00Z",
    },
  ]);

  assert.notEqual(code, 0);
  assert.match(stderr, /installation_suspended/);
});

// lore:validates github-decides-repo-access#installation-routing-for-every-workflow
test("refuses when the installation registry answers 5xx", async () => {
  const { code, stderr } = await runAgainstRegistry(503, { error: "down" });

  assert.notEqual(code, 0);
  assert.match(stderr, /installation registry answered 503/);
});

// lore:validates github-decides-repo-access#installation-routing-for-every-workflow
test("refuses when the installation registry answers 200 with something other than a list", async () => {
  const { code, stderr } = await runAgainstRegistry(200, {
    account_login: "owner-org",
    installation_id: 5,
  });

  assert.notEqual(code, 0);
  assert.match(stderr, /answered something other than a list/);
});

// lore:validates github-decides-repo-access#installation-routing-for-every-workflow
test("falls back to GITHUB_APP_INSTALLATION_ID without refusing when the owner is absent from the registry", async () => {
  const { stderr, requests } = await runAgainstRegistry(200, [
    { account_login: "other-org", installation_id: 7 },
  ]);

  assert.equal(requests.length > 0, true);
  assert.doesNotMatch(
    stderr,
    /installation registry|installation_suspended|refusing to fall back/,
  );
});

// lore:validates github-decides-repo-access#installation-routing-for-every-workflow
test("sends the station token as a bearer header on the registry read", async () => {
  const { requests } = await runAgainstRegistry(200, [], {
    LORE_STATION_TOKEN: "station-secret",
  });

  assert.equal(requests[0].authorization, "Bearer station-secret");
});
