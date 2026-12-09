import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = new URL("./lint-repo.sh", import.meta.url).pathname;

function lintWith(failingTarget, args = []) {
  const dir = mkdtempSync(join(tmpdir(), "lint-repo-"));
  const calls = join(dir, "calls");
  const stub = join(dir, "eslint");

  writeFileSync(
    stub,
    `#!/usr/bin/env bash\necho "$NODE_OPTIONS $*" >> ${calls}\n[ "$1" != "${failingTarget}" ]\n`,
    { mode: 0o755 },
  );
  const run = spawnSync("bash", [script, ...args], {
    env: { ...process.env, LORE_ESLINT: stub },
    encoding: "utf8",
  });

  return {
    status: run.status,
    calls: readFileSync(calls, "utf8").trim().split("\n"),
  };
}

test("lints apps/ without web-ui, then everything outside apps/, each with a 7 GB heap", () => {
  assert.deepEqual(lintWith("none"), {
    status: 0,
    calls: [
      "--max-old-space-size=7168 apps --ignore-pattern apps/web-ui/**",
      "--max-old-space-size=7168 . --ignore-pattern apps/**",
    ],
  });
});

test("still lints everything outside apps/ when apps/ has errors, and fails", () => {
  const { status, calls } = lintWith("apps");

  assert.deepEqual({ status, runs: calls.length }, { status: 1, runs: 2 });
});

test("fails when only the files outside apps/ have errors", () => {
  assert.equal(lintWith(".").status, 1);
});

test("passes extra arguments, such as --quiet, to both eslint runs", () => {
  assert.deepEqual(lintWith("none", ["--quiet"]).calls, [
    "--max-old-space-size=7168 apps --ignore-pattern apps/web-ui/** --quiet",
    "--max-old-space-size=7168 . --ignore-pattern apps/** --quiet",
  ]);
});

test("the lint row of the pull request checks runs this script, not one whole-repo eslint", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/pr-checks.yml", import.meta.url),
    "utf8",
  );
  const row = workflow.slice(workflow.indexOf("- name: lint\n"));

  assert.deepEqual(
    {
      runsScript: /^\s+test: bash scripts\/ci\/lint-repo\.sh$/m.test(
        row.slice(0, row.indexOf("- name:", 1)),
      ),
      wholeRepo: workflow.includes(
        'npx eslint . --ignore-pattern "apps/web-ui/**"',
      ),
    },
    { runsScript: true, wholeRepo: false },
  );
});
