import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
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

const OIDC_URL = "https://github.example/oidc?api-version=2";

/** A PATH whose `curl` gives the `answers` in turn, the last one for every later call, logging the URLs and the Authorization headers it was asked with (a header given as `@file` is read from the file). A call to GitHub's identity-token URL is no turn: it answers `oidc`, by default a token numbered by the call, and logs the audience asked for. */
function fakeCurl(answers, oidc = {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-live-build-bin-"));

  answers.forEach(({ body, status }, index) => {
    writeFileSync(join(dir, `answer-${index + 1}.json`), JSON.stringify(body));
    writeFileSync(join(dir, `status-${index + 1}`), String(status));
  });
  writeFileSync(
    join(dir, "curl"),
    `#!/usr/bin/env bash
out="" url="" auth="" audience=""
for arg in "$@"; do
  [ "$prev" = "-o" ] && out="$arg"
  case "$arg" in
    http*) url="$arg" ;;
    Authorization:*) auth="$arg" ;;
    @*) auth="$(cat "\${arg#@}")" ;;
    audience=*) audience="$arg" ;;
  esac
  prev="$arg"
done
if [ "$url" = "${OIDC_URL}" ]; then
  echo "$auth $audience" >> "${dir}/oidc.log"
  issued=$(wc -l < "${dir}/oidc.log" | tr -d ' ')
  echo '${JSON.stringify(oidc.body ?? { value: "run-token-ISSUED" })}' | sed "s/ISSUED/$issued/" > "$out"
  echo ${oidc.status ?? 200}
  exit 0
fi
echo "$url" >> "${dir}/urls.log"
[ -n "$auth" ] && echo "$auth" >> "${dir}/auth.log"
call=$(wc -l < "${dir}/urls.log" | tr -d ' ')
[ "$call" -gt ${answers.length} ] && call=${answers.length}
cp "${dir}/answer-$call.json" "$out"
cat "${dir}/status-$call"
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
  answers = [{ body, status }],
  oidc,
  expected,
  env = {},
}) {
  const bin = fakeCurl(answers, oidc);
  const result = spawnSync("bash", [SCRIPT, service, expected], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      LORE_API_URL: "https://lore.example",
      LORE_SMOKE_TOKEN: "t",
      ACTIONS_ID_TOKEN_REQUEST_URL: OIDC_URL,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      VERIFY_ATTEMPTS: "2",
      VERIFY_INTERVAL: "0",
      VERIFY_MAIN_REF: "main",
      ...env,
    },
  });
  const logged = (file) =>
    existsSync(join(bin, file)) ? readFileSync(join(bin, file), "utf8") : "";

  return {
    ...result,
    urls: logged("urls.log"),
    auth: logged("auth.log"),
    oidc: logged("oidc.log"),
  };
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

test("confirms lore-api on /api/version with the run's GitHub identity token addressed to LORE_API_URL, and with no LORE_SMOKE_TOKEN", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: { build: newer },
    expected: newer,
    env: {
      LORE_API_URL: "https://lore.example/",
      LORE_SMOKE_TOKEN: "",
      VERIFY_UNREADABLE: "warn",
    },
  });

  assert.deepEqual(
    [result.status, result.urls, result.auth, result.oidc],
    [
      0,
      "https://lore.example/api/version\n",
      "Authorization: Bearer run-token-1\n",
      "Authorization: Bearer request-token audience=https://lore.example/\n",
    ],
  );
  assert.doesNotMatch(result.stdout, /::warning::/);
});

test("never sends lore-api the LORE_SMOKE_TOKEN, and asks GitHub for a new identity token on every attempt", () => {
  const { dir, older, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    answers: [
      { body: { build: older }, status: 200 },
      { body: { build: newer }, status: 200 },
    ],
    expected: newer,
  });

  assert.deepEqual(
    [result.status, result.auth],
    [
      0,
      "Authorization: Bearer run-token-1\nAuthorization: Bearer run-token-2\n",
    ],
  );
});

test("in a job with no identity token to ask for, warns that lore-api's rollout is not confirmed, names the missing id-token permission and asks lore-api nothing", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: { build: newer },
    expected: newer,
    env: { ACTIONS_ID_TOKEN_REQUEST_URL: "", VERIFY_UNREADABLE: "warn" },
  });

  assert.deepEqual([result.status, result.urls], [0, ""]);
  assert.match(
    result.stdout,
    /::warning::The rollout of .* is not confirmed: .*id-token: write/,
  );
});

test("asks again when GitHub issues no identity token, and fails when it never does, asking lore-api nothing", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: { build: newer },
    oidc: { status: 503, body: {} },
    expected: newer,
    env: { VERIFY_UNREADABLE: "warn" },
  });

  assert.deepEqual([result.status, result.urls], [1, ""]);
  assert.equal(result.oidc.trim().split("\n").length, 2);
  assert.match(result.stderr, /GitHub issued no identity token/);
});

test("warns and passes when lore-api refuses the identity token with 401 three times in a row, naming what lore-api accepts", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: { error: "invalid token" },
    status: 401,
    expected: newer,
    env: { VERIFY_UNREADABLE: "warn", VERIFY_ATTEMPTS: "9" },
  });

  assert.equal(result.status, 0);
  assert.equal(result.urls.trim().split("\n").length, 3);
  assert.match(
    result.stdout,
    /::warning::.*did not accept this run's GitHub identity token/,
  );
});

test("asks again with a new identity token after two 401s, as of a lore-api that cannot fetch GitHub's keys yet, and counts anew after any other answer", () => {
  const { dir, older, newer } = repo();
  const refused = { body: { error: "invalid token" }, status: 401 };
  const result = verify({
    cwd: dir,
    service: "lore-api",
    answers: [
      refused,
      refused,
      { body: { build: older }, status: 200 },
      refused,
      refused,
      { body: { build: newer }, status: 200 },
    ],
    expected: newer,
    env: { VERIFY_UNREADABLE: "warn", VERIFY_ATTEMPTS: "9" },
  });

  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    new RegExp(`attempt 6/9: lore-api runs ${newer}`),
  );
  assert.match(result.auth, /run-token-6\n$/);
  assert.doesNotMatch(result.stdout, /::warning::/);
});

test("waits through a 404 of a lore-api that does not serve /api/version yet, then through the older build, until the deployed one answers", () => {
  const { dir, older, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    answers: [
      { body: { error: "Not Found" }, status: 404 },
      { body: { build: older }, status: 200 },
      { body: { build: newer }, status: 200 },
    ],
    expected: newer,
    env: {
      LORE_SMOKE_TOKEN: "",
      VERIFY_UNREADABLE: "warn",
      VERIFY_ATTEMPTS: "5",
    },
  });

  assert.equal(result.status, 0);
  assert.match(result.stdout, /attempt 1\/5: lore-api runs <no answer: .*404/);
  assert.match(
    result.stdout,
    new RegExp(`attempt 2/5: lore-api runs ${older}, expected ${newer}`),
  );
  assert.match(
    result.stdout,
    new RegExp(`attempt 3/5: lore-api runs ${newer}`),
  );
});

test("fails a lore-api that answers 404 on /api/version until the last attempt, even with VERIFY_UNREADABLE=warn", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: {},
    status: 404,
    expected: newer,
    env: { LORE_SMOKE_TOKEN: "", VERIFY_UNREADABLE: "warn" },
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /lore-api never answered which build it runs/);
});

test("without LORE_API_URL, warns that lore-api's rollout is not confirmed and names the URL, not a stored token, as missing", () => {
  const { dir, newer } = repo();
  const result = verify({
    cwd: dir,
    service: "lore-api",
    body: {},
    expected: newer,
    env: {
      LORE_API_URL: "",
      LORE_SMOKE_TOKEN: "",
      VERIFY_UNREADABLE: "warn",
    },
  });

  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /::warning::The rollout of .* is not confirmed: .*LORE_API_URL must be set/,
  );
  assert.doesNotMatch(result.stdout, /LORE_SMOKE_TOKEN/);
});

test("reads stations and lore-mcp from /api/versions with the token", () => {
  const { dir, newer } = repo();

  for (const service of ["stations", "lore-mcp"]) {
    const result = verify({
      cwd: dir,
      service,
      body: { lore: { [service]: { build: newer } } },
      expected: newer,
    });

    assert.deepEqual(
      [result.status, result.urls, result.auth],
      [0, "https://lore.example/api/versions\n", "Authorization: Bearer t\n"],
      service,
    );
  }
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
