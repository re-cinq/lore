import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve("scripts/ci/verify-live-build.sh");

/** A git repo whose main has two commits, plus one commit on a side branch. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "verify-live-build-repo-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "ci@example.com");
  git("config", "user.name", "ci");
  git("commit", "--quiet", "--allow-empty", "-m", "older");
  const older = git("rev-parse", "--short=7", "HEAD");

  git("commit", "--quiet", "--allow-empty", "-m", "newer");
  const newer = git("rev-parse", "--short=7", "HEAD");

  git("checkout", "--quiet", "-b", "side");
  git("commit", "--quiet", "--allow-empty", "-m", "side");
  const side = git("rev-parse", "--short=7", "HEAD");

  git("checkout", "--quiet", "main");

  return { dir, older, newer, side };
}

/** A PATH whose `curl` answers with `body` and HTTP `status`, logging the URLs it was asked for. */
function fakeCurl(body, status) {
  const dir = mkdtempSync(join(tmpdir(), "verify-live-build-bin-"));

  writeFileSync(join(dir, "answer.json"), JSON.stringify(body));
  writeFileSync(
    join(dir, "curl"),
    `#!/usr/bin/env bash
out=""
for arg in "$@"; do
  [ "$prev" = "-o" ] && out="$arg"
  case "$arg" in http*) echo "$arg" >> "${dir}/urls.log" ;; esac
  prev="$arg"
done
cp "${dir}/answer.json" "$out"
printf '%s' "${status}"
`,
  );
  chmodSync(join(dir, "curl"), 0o755);

  return dir;
}

function verify({
  cwd,
  service = "stations",
  body,
  status = 200,
  expected,
  env = {},
}) {
  const bin = fakeCurl(body, status);
  const result = spawnSync("bash", [SCRIPT, service, expected], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LORE_API_URL: "https://lore.example",
      LORE_SMOKE_TOKEN: "t",
      VERIFY_ATTEMPTS: "2",
      VERIFY_INTERVAL: "0",
      VERIFY_MAIN_REF: "main",
      ...env,
    },
  });
  let urls = "";

  try {
    urls = readFileSync(join(bin, "urls.log"), "utf8");
  } catch {
    urls = "";
  }

  return { ...result, urls };
}

const stationsOn = (build) => ({ lore: { stations: { build } } });

test("passes when the service reports exactly the deployed build", () => {
  const { dir, newer } = repo();

  assert.equal(
    verify({ cwd: dir, body: stationsOn(newer), expected: newer }).status,
    0,
  );
});

test("passes when the service runs a newer build of main that contains the deployed one", () => {
  const { dir, older, newer } = repo();

  assert.equal(
    verify({ cwd: dir, body: stationsOn(newer), expected: older }).status,
    0,
  );
});

test("fails loudly when the service keeps reporting an older build", () => {
  const { dir, older, newer } = repo();
  const result = verify({ cwd: dir, body: stationsOn(older), expected: newer });

  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    new RegExp(`stations never reported ${newer} .*last seen: ${older}`),
  );
});

test("does not accept a newer build from a branch that is not main", () => {
  const { dir, newer, side } = repo();

  assert.equal(
    verify({ cwd: dir, body: stationsOn(side), expected: newer }).status,
    1,
  );
});

test("stops at once on HTTP 403 and says the token cannot read the versions, not that the deploy failed", () => {
  const { dir, newer } = repo();
  const result = verify({ cwd: dir, body: {}, status: 403, expected: newer });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /HTTP 403: the token may not read it/);
  assert.doesNotMatch(result.stdout, /attempt 2\//);
});

test("with VERIFY_UNREADABLE=warn, warns and passes when it cannot read the build, so the smoke test still judges the deploy", () => {
  const { dir, newer } = repo();
  const denied = verify({
    cwd: dir,
    body: {},
    status: 403,
    expected: newer,
    env: { VERIFY_UNREADABLE: "warn" },
  });
  const tokenless = verify({
    cwd: dir,
    body: {},
    expected: newer,
    env: { VERIFY_UNREADABLE: "warn", LORE_SMOKE_TOKEN: "" },
  });

  for (const result of [denied, tokenless]) {
    assert.equal(result.status, 0);
    assert.match(
      result.stdout,
      /::warning::The rollout of .* is not confirmed/,
    );
    assert.doesNotMatch(result.stdout, /attempt 2\//);
  }
  assert.equal(tokenless.urls, "");
});

test("with VERIFY_UNREADABLE=warn, still fails when the service keeps reporting an older build", () => {
  const { dir, older, newer } = repo();

  assert.equal(
    verify({
      cwd: dir,
      body: stationsOn(older),
      expected: newer,
      env: { VERIFY_UNREADABLE: "warn" },
    }).status,
    1,
  );
});

test("says it got no answer, not that the deploy failed, when the endpoint never answers", () => {
  const { dir, newer } = repo();
  const result = verify({ cwd: dir, body: {}, status: 503, expected: newer });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /stations never answered which build it runs/);
});

test("reads lore-api's build from the instance that answered, not from its last recorded start", () => {
  const { dir, older, newer } = repo();
  const body = {
    latest: { build: newer },
    lore: { "lore-api": { build: older } },
  };

  assert.equal(
    verify({ cwd: dir, service: "lore-api", body, expected: newer }).status,
    0,
  );
});

test("checks lore-ui on its public URL when one is set", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-ui",
    body: { version: newer },
    expected: newer,
    env: { LORE_UI_URL: "https://ui.example" },
  });

  assert.deepEqual(
    [result.status, result.urls],
    [0, "https://ui.example/api/version\n"],
  );
});

test("refreshes a stale origin/main before rejecting a newer live build", () => {
  const { dir: origin, older } = repo();
  const clone = mkdtempSync(join(tmpdir(), "verify-live-build-clone-"));
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  git(clone, "clone", "--quiet", origin, ".");
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "newest");
  const newest = git(origin, "rev-parse", "--short=7", "HEAD");

  git(clone, "fetch", "--quiet", "origin", "main");
  git(clone, "update-ref", "refs/remotes/origin/main", older);
  const result = verify({
    cwd: clone,
    body: stationsOn(newest),
    expected: older,
    env: { VERIFY_MAIN_REF: "origin/main" },
  });

  assert.equal(result.status, 0);
});
