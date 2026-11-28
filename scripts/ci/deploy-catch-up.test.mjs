import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import {
  SERVICES,
  VALUES_FILE,
  deployedTag,
  holdReason,
} from "./deploy-catch-up.mjs";

const SCRIPT = resolve("scripts/ci/deploy-catch-up.mjs");
const WORKFLOWS = SERVICES.map(
  (entry) => `.github/workflows/${entry.workflow}`,
);

function setTag(values, { tagPath, prefix = "" }, tag) {
  const parent = tagPath.slice(0, -1).reduce((node, key) => node[key], values);

  parent[tagPath.at(-1)] = `${prefix}${tag}`;
}

/** A repo holding the real build workflows and values file, every service deployed from its first commit. */
function deployedRepo() {
  const dir = mkdtempSync(join(tmpdir(), "deploy-catch-up-repo-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

  git("init", "--quiet");
  git("config", "user.email", "ci@example.com");
  git("config", "user.name", "ci");

  for (const file of [...WORKFLOWS, VALUES_FILE]) {
    mkdirSync(join(dir, dirname(file)), { recursive: true });
    copyFileSync(file, join(dir, file));
  }
  git("add", ".");
  git("commit", "--quiet", "-m", "services");
  const built = git("rev-parse", "--short=7", "HEAD");
  const values = parse(readFileSync(join(dir, VALUES_FILE), "utf8"));

  for (const entry of SERVICES) {
    setTag(values, entry, built);
  }
  writeFileSync(join(dir, VALUES_FILE), stringify(values));
  git("commit", "--quiet", "-am", `deploy(all): ${built}`);

  return { dir, git };
}

/** A PATH whose `gh` answers `run list` with `latestRun` and records every call. */
function fakeGh(latestRun, failingWorkflow = "none") {
  const dir = mkdtempSync(join(tmpdir(), "deploy-catch-up-bin-"));
  const log = join(dir, "calls.log");
  const answer = JSON.stringify(latestRun ? [latestRun] : []);

  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "gh $*" >> "${log}"
case "$1 $2" in
  "run list") echo '${answer}' ;;
  "workflow run") if [ "$3" = "${failingWorkflow}" ]; then exit 1; fi ;;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);

  return { dir, log };
}

function catchUpRun(cwd, latestRun, failingWorkflow) {
  const gh = fakeGh(latestRun, failingWorkflow);
  const result = spawnSync("node", [SCRIPT], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${gh.dir}:${process.env.PATH}`,
      GH_TOKEN: "t",
      GITHUB_REPOSITORY: "re-cinq/lore",
    },
  });
  let calls = "";

  try {
    calls = readFileSync(gh.log, "utf8");
  } catch {
    calls = "";
  }

  return { status: result.status, calls };
}

function catchUp(cwd, latestRun) {
  return catchUpRun(cwd, latestRun).calls;
}

function landApiChange({ dir, git }) {
  mkdirSync(join(dir, "apps/lore-api"), { recursive: true });
  writeFileSync(join(dir, "apps/lore-api/fix.ts"), "export const fixed = 1;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "fix lore-api");

  return git("rev-parse", "HEAD");
}

const finishedPushRun = {
  status: "completed",
  conclusion: "failure",
  event: "push",
  headSha: "0000000",
};

test("touches nothing when every service runs its last change", () => {
  const calls = catchUp(deployedRepo().dir, finishedPushRun);

  assert.doesNotMatch(calls, /gh workflow run|gh issue/);
});

test("restarts the build of a service whose last change on main never deployed and records it on its deploy-failed issue", () => {
  const repo = deployedRepo();

  landApiChange(repo);
  const calls = catchUp(repo.dir, finishedPushRun);

  assert.match(calls, /gh workflow run build-lore-api\.yml --ref main/);
  assert.match(calls, /gh issue create .*Deploy failed: lore-api is running/);
  assert.doesNotMatch(
    calls,
    /gh workflow run build-(stations|ui|mcp-server|agent-image)/,
  );
});

test("leaves a service alone while its build is still on its way", () => {
  const repo = deployedRepo();

  landApiChange(repo);
  const calls = catchUp(repo.dir, {
    ...finishedPushRun,
    status: "in_progress",
  });

  assert.doesNotMatch(calls, /gh workflow run|gh issue/);
});

test("does not restart a service again once a dispatched build containing the change ran, even after main moved on", () => {
  const repo = deployedRepo();
  const changed = landApiChange(repo);

  writeFileSync(join(repo.dir, "notes.md"), "unrelated\n");
  repo.git("add", ".");
  repo.git("commit", "--quiet", "-m", "docs");
  const calls = catchUp(repo.dir, {
    status: "completed",
    conclusion: "failure",
    event: "workflow_dispatch",
    headSha: changed,
  });

  assert.doesNotMatch(calls, /gh workflow run|gh issue/);
});

test("a dispatched build that predates the change does not hold back a restart", () => {
  assert.equal(
    holdReason({
      latest: { status: "completed" },
      dispatches: [{ headSha: "a".repeat(40), conclusion: "failure" }],
      containsChange: () => false,
    }),
    null,
  );
});

test("ignores a pull request run that lists under the branch name main", () => {
  const repo = deployedRepo();

  landApiChange(repo);
  const calls = catchUp(repo.dir, {
    ...finishedPushRun,
    status: "in_progress",
    event: "pull_request",
  });

  assert.match(calls, /gh workflow run build-lore-api\.yml --ref main/);
});

test("leaves a tag that a rollback revert pinned alone", () => {
  const repo = deployedRepo();
  const changed = landApiChange(repo).slice(0, 7);
  const valuesPath = join(repo.dir, VALUES_FILE);
  const values = parse(readFileSync(valuesPath, "utf8"));

  setTag(values, SERVICES[0], changed);
  writeFileSync(valuesPath, stringify(values));
  repo.git("commit", "--quiet", "-am", `deploy(lore-api): ${changed}`);
  repo.git("revert", "--no-edit", "HEAD");
  const calls = catchUp(repo.dir, finishedPushRun);

  assert.doesNotMatch(calls, /gh workflow run|gh issue/);
});

test("every service's tag path reads a short commit from the real cluster values file", () => {
  const values = parse(readFileSync(VALUES_FILE, "utf8"));

  assert.deepEqual(
    SERVICES.filter(
      (entry) => !/^[0-9a-f]{7}$/.test(deployedTag(values, entry)),
    ).map((entry) => entry.service),
    [],
  );
});

test("a service whose build cannot be dispatched does not stop the others, and the run fails", () => {
  const repo = deployedRepo();

  landApiChange(repo);
  mkdirSync(join(repo.dir, "apps/web-ui"), { recursive: true });
  writeFileSync(
    join(repo.dir, "apps/web-ui/fix.ts"),
    "export const fixed = 1;\n",
  );
  repo.git("add", ".");
  repo.git("commit", "--quiet", "-m", "fix web-ui");
  const { status, calls } = catchUpRun(
    repo.dir,
    finishedPushRun,
    "build-lore-api.yml",
  );

  assert.deepEqual(
    [status, /gh workflow run build-ui\.yml --ref main/.test(calls)],
    [1, true],
  );
});

test("a dispatched build that a newer run replaced before it ran does not count as a try", () => {
  assert.equal(
    holdReason({
      latest: { status: "completed" },
      dispatches: [{ headSha: "a".repeat(40), conclusion: "cancelled" }],
      containsChange: () => true,
    }),
    null,
  );
});

test("a failed dispatch with the change counts as a try even behind a newer replaced one", () => {
  assert.match(
    holdReason({
      latest: { status: "completed" },
      dispatches: [
        { headSha: "b".repeat(40), conclusion: "cancelled" },
        { headSha: "a".repeat(40), conclusion: "failure" },
      ],
      containsChange: () => true,
    }),
    /dispatched build of aaaaaaa, which contains the change, already ended failure/,
  );
});
