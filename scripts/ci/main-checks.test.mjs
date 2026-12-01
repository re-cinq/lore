import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

// Main Checks runs the quick checks of pr-checks.yml on main after a merge, and
// reports a failure on one issue. These tests hold its trigger, its guard, the
// command it shares with the pull-request row, and the report.
const WORKFLOWS = ".github/workflows";
const workflow = parse(readFileSync(`${WORKFLOWS}/main-checks.yml`, "utf8"));
const prChecks = parse(readFileSync(`${WORKFLOWS}/pr-checks.yml`, "utf8"));
const GUARD = "vars.LORE_MIRROR != 'true'";
const REPORT = "scripts/ci/report-main-checks-failure.sh";

function stepsOf(job) {
  return workflow.jobs[job].steps;
}

test("it runs on a push to main and by hand, and never on a pull request", () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), [
    "push",
    "workflow_dispatch",
  ]);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
});

test("a push that changes only the image tags of the cluster's values file starts no run", () => {
  assert.deepEqual(workflow.on.push["paths-ignore"], [
    "deploy/clusters/internal-cluster.values.yaml",
  ]);

  // The file the deploy bumps write: a renamed values file would make every bump start a run.
  for (const file of ["build-stations.yml", "build-lore-api.yml"]) {
    assert.match(
      readFileSync(`${WORKFLOWS}/${file}`, "utf8"),
      /deploy\/clusters\/internal-cluster\.values\.yaml|bump-image-tag\.sh/,
    );
  }
});

test("a newer push supersedes a run that is still going", () => {
  assert.deepEqual(workflow.concurrency, {
    group: "main-checks",
    "cancel-in-progress": true,
  });
});

test("the workflow reads the repository and only the report may write issues", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(workflow.jobs["quick-checks"].permissions, undefined);
  assert.deepEqual(workflow.jobs["report-failure"].permissions, {
    contents: "read",
    issues: "write",
  });
});

test("every job is skipped on the public mirror", () => {
  assert.equal(workflow.jobs["quick-checks"].if, GUARD);
  assert.equal(workflow.jobs["report-failure"].if, `${GUARD} && failure()`);
});

test("it runs the quick-checks row of pr-checks.yml through the shared row steps, on the pushed commit", () => {
  const row = prChecks.jobs.checks.strategy.matrix.include.find(
    (entry) => entry.name === "quick-checks",
  );
  const [checkout, shared] = stepsOf("quick-checks");

  assert.match(checkout.uses, /^actions\/checkout@/);
  // No ref: the checkout is the commit that was pushed to main.
  assert.deepEqual(checkout.with, { "persist-credentials": false });
  assert.equal(shared.uses, "./.github/actions/ci-row");
  assert.deepEqual(shared.with, {
    build: row.build,
    test: `${row.test} 2>&1 | tee quick-checks.log`,
  });
});

test("no build or deploy workflow waits for it", () => {
  assert.deepEqual(Object.keys(workflow.jobs), [
    "quick-checks",
    "report-failure",
  ]);
  assert.equal(workflow.on.workflow_call, undefined);
});

test("a failure is reported with the pushed commit and the names of the failed checks", () => {
  const job = workflow.jobs["report-failure"];
  const named = stepsOf("quick-checks").find((step) => step.id === "failed");
  const report = job.steps.at(-1);

  assert.equal(job.needs, "quick-checks");
  assert.equal(named.if, "failure()");
  assert.match(named.run, /\^\\\[lore\\\] failed: /);
  assert.equal(
    workflow.jobs["quick-checks"].outputs.failed,
    "${{ steps.failed.outputs.names }}",
  );
  assert.equal(report.env.FAILED, "${{ needs.quick-checks.outputs.failed }}");
  assert.equal(
    report.run,
    `bash ${REPORT} "$GITHUB_SHA" "\${FAILED:-unknown}"`,
  );
});

test("the line the report reads is the one the quick checks print when a check fails", () => {
  assert.match(
    readFileSync("scripts/ci/run-quick-checks.sh", "utf8"),
    /echo "\[lore\] failed: \$\{failed\[\*\]\}"/,
  );
});

/** A PATH with a fake `gh` that records its argv, so the script runs without a token that reaches GitHub. */
function fakeBin({ existingIssue, failing }) {
  const dir = mkdtempSync(join(tmpdir(), "report-main-checks-failure-"));
  const log = join(dir, "calls.log");

  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "gh $*" >> "${log}"
case "$1 $2" in
  "${failing}") exit 1 ;;
  "issue list") echo '${existingIssue}' ;;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);

  return { dir, log };
}

/** Runs the report; `failing` names the one gh call ("issue create") that exits 1. execFileSync throws on a non-zero exit, so a result means the report exited 0. */
function report(env, { existingIssue = "", failing = "none" } = {}) {
  const { dir, log } = fakeBin({ existingIssue, failing });
  const stdout = execFileSync(
    "bash",
    [REPORT, "abc1234def5678900000000000000000000000ff", "scripts docs-site"],
    { env: { ...env, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8" },
  );
  let calls = "";

  try {
    calls = readFileSync(log, "utf8");
  } catch {
    calls = "";
  }

  return { stdout, calls };
}

const ci = {
  GH_TOKEN: "t",
  GITHUB_REPOSITORY: "re-cinq/lore",
  GITHUB_RUN_ID: "42",
  GITHUB_SERVER_URL: "https://github.com",
};

test("files a new main-checks-failed issue naming the commit, the failed checks and the run when none is open", () => {
  const { calls } = report(ci);

  assert.match(
    calls,
    /gh issue create --repo re-cinq\/lore --title Checks failed on main --label main-checks-failed --body/,
  );
  assert.match(
    calls,
    /commit \| \[`abc1234`\]\(https:\/\/github\.com\/re-cinq\/lore\/commit\/abc1234def5678900000000000000000000000ff\)/,
  );
  assert.match(calls, /failed checks \| scripts docs-site/);
  assert.match(
    calls,
    /https:\/\/github\.com\/re-cinq\/lore\/actions\/runs\/42/,
  );
  assert.match(
    calls,
    /gh issue list --repo re-cinq\/lore --state open --label main-checks-failed --search "Checks failed on main" in:title/,
  );
  assert.doesNotMatch(calls, /gh issue comment/);
});

test("comments on the open main-checks-failed issue #17 instead of filing a second one while main stays red", () => {
  const { calls } = report(ci, { existingIssue: "17" });

  assert.match(calls, /gh issue comment 17 --repo re-cinq\/lore --body/);
  assert.doesNotMatch(calls, /gh issue create/);
});

test("creates the main-checks-failed label before it lists or files an issue", () => {
  const { calls } = report(ci);

  assert.match(
    calls,
    /gh label create main-checks-failed --repo re-cinq\/lore --color B60205/,
  );
  assert.ok(calls.indexOf("gh label create") < calls.indexOf("gh issue list"));
  assert.ok(calls.indexOf("gh issue list") < calls.indexOf("gh issue create"));
});

test("a lookup of the open issue that fails files nothing, so a second issue cannot be made, and the report still exits 0", () => {
  const { stdout, calls } = report(ci, { failing: "issue list" });

  assert.match(
    stdout,
    /could not look up the open main-checks-failed issue; not filing a possible duplicate/,
  );
  assert.doesNotMatch(calls, /gh issue create|gh issue comment/);
});

test("exits 0 and says so when gh cannot file the issue", () => {
  const { stdout } = report(ci, { failing: "issue create" });

  assert.match(stdout, /could not file the main-checks-failed issue/);
});

test("exits 0 and says so when gh cannot comment on the open issue", () => {
  const { stdout, calls } = report(ci, {
    existingIssue: "17",
    failing: "issue comment",
  });

  assert.match(stdout, /could not comment on issue #17/);
  assert.doesNotMatch(calls, /gh issue create/);
});

test("a label that cannot be created does not stop the report", () => {
  const { calls } = report(ci, { failing: "label create" });

  assert.match(calls, /gh issue create/);
});

test("without GH_TOKEN the report explains and never calls gh", () => {
  const { stdout, calls } = report({ GITHUB_REPOSITORY: "re-cinq/lore" });

  assert.match(stdout, /GH_TOKEN\/GITHUB_REPOSITORY unset/);
  assert.equal(calls, "");
});
