import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

test("check-orphaned-tests.mjs passes because all test files are matched by a configured runner", () => {
  try {
    execFileSync("node", ["scripts/check-orphaned-tests.mjs"], {
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (err) {
    if (
      err.code === "ENOENT" ||
      (err.message && err.message.includes("Cannot find module"))
    ) {
      assert.fail(
        "Behaviour absent: scripts/check-orphaned-tests.mjs does not exist yet. Claim: Three test suites went unrun this week because no CI job was configured for them",
      );
    }

    const output = (err.stdout || "") + (err.stderr || "");

    assert.fail(
      `The check failed, meaning there are still orphaned tests or it crashed:\n${output}`,
    );
  }
});

test("the check is wired up in github workflows", () => {
  const workflowsDir = join(".github", "workflows");
  const files = readdirSync(workflowsDir);

  const quickChecksScript = join("scripts", "ci", "run-quick-checks.sh");
  const workflowFiles = files
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
    .map((file) => join(workflowsDir, file));
  const runsQuickChecks = workflowFiles.some((file) =>
    readFileSync(file, "utf8").includes(quickChecksScript.replace(/\\/g, "/")),
  );
  const wiredUp =
    workflowFiles.some((file) =>
      readFileSync(file, "utf8").includes("scripts/check-orphaned-tests.mjs"),
    ) ||
    (runsQuickChecks &&
      readFileSync(quickChecksScript, "utf8").includes(
        "scripts/check-orphaned-tests.mjs",
      ));

  assert.ok(
    wiredUp,
    "Expected scripts/check-orphaned-tests.mjs to be run in a GitHub Actions workflow",
  );
});
