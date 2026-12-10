import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const listTestsScript = join(
  repository,
  "libs/shared/scripts/trace/list-tests.mjs",
);
const fileA = "apps/fixture/src/a.test.js";
const fileB = "apps/fixture/src/b.test.js";
let root;

function writeTestFile(file, name) {
  writeFileSync(
    join(root, file),
    [
      'import { it, expect } from "vitest";',
      `it("${name}", () => expect(1).toEqual(1));`,
      "",
    ].join(NL),
  );
}

// Two packages: apps/fixture holds two test files, apps/broken a vitest config
// that throws, so listing it at all leaves its warning on stderr.
before(() => {
  root = mkdtempSync(join(tmpdir(), "lore-list-tests-selection-"));
  symlinkSync(
    join(repository, "node_modules"),
    join(root, "node_modules"),
    "dir",
  );

  for (const pkg of ["apps/fixture", "apps/broken"]) {
    mkdirSync(join(root, pkg, "src"), { recursive: true });
    writeFileSync(
      join(root, pkg, "package.json"),
      JSON.stringify({ type: "module" }),
    );
  }
  writeFileSync(
    join(root, "apps/fixture/vitest.config.mjs"),
    `export default {};${NL}`,
  );
  writeFileSync(
    join(root, "apps/broken/vitest.config.mjs"),
    `throw new Error("apps/broken must not be listed");${NL}`,
  );
  writeTestFile(fileA, "a");
  writeTestFile(fileB, "b");
});

after(() => rmSync(root, { recursive: true, force: true }));

function listTests(env, input = "") {
  const listed = spawnSync(process.execPath, [listTestsScript], {
    cwd: root,
    env: {
      ...process.env,
      LORE_TRACE_PKGS: "apps/fixture,apps/broken",
      LORE_TRACE_SCOPE: "src",
      ...env,
    },
    input,
    encoding: "utf8",
    timeout: 60000,
  });

  assert.equal(listed.status, 0, listed.stderr);

  return {
    files: [...new Set(JSON.parse(listed.stdout).map((d) => d.file))].sort(),
    stderr: listed.stderr,
  };
}

test(
  "lists only the test files on stdin, and only their packages, when LORE_LIST_FROM_STDIN is 1",
  { timeout: 60000 },
  () => {
    const { files, stderr } = listTests(
      { LORE_LIST_FROM_STDIN: "1" },
      `${fileA}${NL}`,
    );

    assert.deepEqual(files, [fileA]);
    assert.doesNotMatch(stderr, /apps\/broken/);
  },
);

test(
  "lists every test of every package without LORE_LIST_FROM_STDIN, whatever stdin holds",
  { timeout: 60000 },
  () => {
    const { files, stderr } = listTests({}, `${fileA}${NL}`);

    assert.deepEqual(files, [fileA, fileB]);
    assert.match(stderr, /apps\/broken contributed no tests/);
  },
);
