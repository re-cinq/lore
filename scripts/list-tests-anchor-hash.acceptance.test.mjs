import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const BT = String.fromCharCode(96);
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const listTestsScript = join(
  repository,
  "libs/shared/scripts/trace/list-tests.mjs",
);
const testFile = "apps/fixture/src/cases.test.js";
const specFile = "specs/fixture/spec.md";

function anchorHash(line) {
  const normalized = line.toLowerCase().replace(/[^a-z0-9]/g, "");

  return createHash("sha256").update(normalized).digest("hex").slice(0, 8);
}

test(
  "stamps anchorHash before bindDescriptorsToSpecLinks so hashed links bind across stale line numbers while unhashable lines fall back to line ranges",
  { timeout: 60000 },
  () => {
    const hashableDeclaration =
      'it("stamps anchorHash for hashed spec link", () => expect(1).toEqual(1));';
    const expectedHash = anchorHash(hashableDeclaration);
    const root = mkdtempSync(join(tmpdir(), "lore-list-tests-anchor-"));

    try {
      mkdirSync(join(root, "apps/fixture/src"), { recursive: true });
      mkdirSync(join(root, "specs/fixture"), { recursive: true });
      symlinkSync(
        join(repository, "node_modules"),
        join(root, "node_modules"),
        "dir",
      );
      writeFileSync(
        join(root, "apps/fixture/package.json"),
        JSON.stringify({ type: "module" }),
      );
      writeFileSync(
        join(root, "apps/fixture/vitest.config.mjs"),
        `export default {};${NL}`,
      );
      writeFileSync(
        join(root, testFile),
        [
          'import { it, expect } from "vitest";',
          hashableDeclaration,
          'it("a", () =>',
          "  expect(1).toEqual(1)",
          ");",
          "",
        ].join(NL),
      );
      writeFileSync(
        join(root, specFile),
        [
          "# Fixture Spec",
          "",
          `The hashable test binds by anchor hash. ([validated by ${BT}stamps anchorHash${BT} @${expectedHash}](${testFile}#L999))`,
          "",
          `The unhashable test falls back to line range. ([validated by ${BT}a${BT}](${testFile}#L4))`,
          "",
        ].join(NL),
      );

      const descriptors = JSON.parse(
        execFileSync(process.execPath, [listTestsScript], {
          cwd: root,
          env: {
            ...process.env,
            LORE_TRACE_PKGS: "apps/fixture",
            LORE_TRACE_SCOPE: "src",
          },
          encoding: "utf8",
          timeout: 60000,
        }),
      );
      const hashable = descriptors.find(
        (entry) => entry.name === "stamps anchorHash for hashed spec link",
      );
      const unhashable = descriptors.find((entry) => entry.name === "a");

      assert.equal(hashable?.anchorHash, expectedHash);
      assert.equal(hashable?.spec, `${specFile}#0`);
      assert.equal(unhashable?.anchorHash, undefined);
      assert.equal(unhashable?.spec, `${specFile}#1`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
