import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const SCRIPT = "scripts/ci/run-quick-checks.sh";
const checkNames = [
  ...readFileSync(SCRIPT, "utf8").matchAll(/^ {2}"([a-z-]+)\|/gm),
].map((match) => match[1]);

function runWithSkip(skippedNames) {
  return spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, LORE_QUICK_CHECKS_SKIP: skippedNames.join(" ") },
  });
}

test("skipping every check exits 0 and names each as skipped on a draft", () => {
  const result = runWithSkip(checkNames);

  assert.equal(result.status, 0);

  for (const name of checkNames) {
    assert.match(
      result.stdout,
      new RegExp(`\\[lore\\] ${name}: skipped on a draft`),
    );
  }
  assert.match(result.stdout, /quick checks: 0\/0 passed/);
});

test("the quick checks run each of the documentation site's test files, then its pages build and the type check of its SDK examples", () => {
  const tests = [
    "markdown",
    "pages",
    "pages-links",
    "generate-pages",
    "examples",
    "sdk-reference",
  ]
    .map((name) => `node --test website/scripts/${name}.test.mjs`)
    .join(" && ");

  assert.ok(
    readFileSync(SCRIPT, "utf8")
      .split("\n")
      .includes(
        `  "docs-site|${tests} && node website/scripts/generate-pages.mjs && node website/scripts/check-examples.mjs"`,
      ),
  );
});
