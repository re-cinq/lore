import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, RuleTester } from "eslint";
import markdown from "@eslint/markdown";

import rule from "./no-duplicate-fr-labels.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

const tester = new RuleTester({
  plugins: { markdown },
  language: "markdown/gfm",
});

test("no-duplicate-fr-labels reports the second statement labelled FR8.36 in one spec at its line", () => {
  tester.run("no-duplicate-fr-labels", rule, {
    valid: [
      { code: "# Spec\n\n- FR8.36 — Pins.\n- FR8.37 — Logs.\n- Rounds end.\n" },
    ],
    invalid: [
      {
        code: "# Spec\n\n- FR8.36 — Pins.\n- FR8.36 — Logs.\n",
        errors: [{ messageId: "repeated", line: 4 }],
      },
    ],
  });
});

test("eslint.config.mjs warns on a repeated FR label in specs, ADRs and .specify docs", async () => {
  const eslint = new ESLint({ cwd: repoRoot });
  const severities = await Promise.all(
    ["specs/a/spec.md", "adrs/ADR-001-a.md", ".specify/spec.md"].map(
      async (path) =>
        (await eslint.calculateConfigForFile(join(repoRoot, path))).rules?.[
          "lore/no-duplicate-fr-labels"
        ]?.[0],
    ),
  );

  assert.deepEqual(severities, [1, 1, 1]);
});
