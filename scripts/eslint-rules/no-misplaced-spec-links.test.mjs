import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, RuleTester } from "eslint";
import markdown from "@eslint/markdown";

import rule, { countLines } from "./no-misplaced-spec-links.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const specFile = join(repoRoot, "specs/example/spec.md");
const cited = "scripts/eslint-rules/no-misplaced-spec-links.test.mjs";
const options = [{ repoRoot }];

const tester = new RuleTester({
  plugins: { markdown },
  language: "markdown/gfm",
});

function specCase(code) {
  return { code, filename: specFile, options };
}

test("no-misplaced-spec-links accepts a test link at the end of its statement", () => {
  tester.run("no-misplaced-spec-links", rule, {
    valid: [
      specCase(
        `# Spec\n\n- Claims a task. ([validated by claims](${cited}#L1))\n`,
      ),
      specCase(`- Claims a task. ([validated by claims](../../${cited}#L2))\n`),
      specCase(`- Claims a task. ([validated by claims](${cited}))\n`),
    ],
    invalid: [],
  });
});

test("no-misplaced-spec-links reports a test link followed by more of its statement on the statement's line", () => {
  tester.run("no-misplaced-spec-links", rule, {
    valid: [],
    invalid: [
      {
        ...specCase(
          `# Spec\n\n- Claims a task ([validated by claims](${cited}#L1)) and releases it.\n`,
        ),
        errors: [{ messageId: "misplaced", line: 3 }],
      },
    ],
  });
});

test("no-misplaced-spec-links reports a #L99999 past the end of the cited file", () => {
  tester.run("no-misplaced-spec-links", rule, {
    valid: [],
    invalid: [
      {
        ...specCase(
          `- Claims a task. ([validated by claims](${cited}#L99999))\n`,
        ),
        errors: [{ messageId: "pastEnd", line: 1 }],
      },
    ],
  });
});

test("no-misplaced-spec-links leaves a link to a missing file to no-dead-md-links", () => {
  tester.run("no-misplaced-spec-links", rule, {
    valid: [
      specCase(
        "- Claims a task. ([validated by claims](scripts/eslint-rules/absent.test.mjs#L5))\n",
      ),
    ],
    invalid: [],
  });
});

test("countLines counts a last line without a trailing newline", () => {
  assert.deepEqual(
    [countLines(""), countLines("a\nb\n"), countLines("a\nb")],
    [0, 2, 2],
  );
});

test("no-misplaced-spec-links reports a ../ link that climbs out of the checkout without reading it", () => {
  tester.run("no-misplaced-spec-links", rule, {
    valid: [],
    invalid: [
      {
        ...specCase(
          "- Claims a task. ([validated by claims](../../../outside.test.mjs#L1))\n",
        ),
        errors: [{ messageId: "outside", line: 1 }],
      },
    ],
  });
});

test("no-misplaced-spec-links reports a link through a symlink to a file outside the checkout without reading it", () => {
  const checkout = mkdtempSync(join(tmpdir(), "spec-links-checkout-"));
  const elsewhere = mkdtempSync(join(tmpdir(), "spec-links-elsewhere-"));

  writeFileSync(join(elsewhere, "secret.test.mjs"), "one\n");
  symlinkSync(
    join(elsewhere, "secret.test.mjs"),
    join(checkout, "linked.test.mjs"),
  );

  try {
    tester.run("no-misplaced-spec-links", rule, {
      valid: [],
      invalid: [
        {
          code: "- Claims a task. ([validated by claims](linked.test.mjs#L99))\n",
          filename: join(checkout, "specs/example/spec.md"),
          options: [{ repoRoot: checkout }],
          errors: [{ messageId: "outside", line: 1 }],
        },
      ],
    });
  } finally {
    rmSync(checkout, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("eslint.config.mjs checks .specify docs for dead links and misplaced spec links", async () => {
  const config = await new ESLint({ cwd: repoRoot }).calculateConfigForFile(
    join(repoRoot, ".specify/memory/constitution.md"),
  );

  assert.deepEqual(
    [
      config.rules["re-lint/no-dead-md-links"]?.[0],
      config.rules["lore/no-misplaced-spec-links"]?.[0],
    ],
    [2, 2],
  );
});
