import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  distTagOf,
  mismatch,
  releasedFrom,
  run,
  stamped,
  versionOf,
} from "./stamp-npm-version.mjs";

const MANIFEST = `{\n  "name": "@re-cinq/lore-sdk",\n  "version": "0.0.0",\n  "license": "Apache-2.0"\n}\n`;

function packageDir(manifest = MANIFEST) {
  const dir = mkdtempSync(join(tmpdir(), "lore-stamp-"));

  writeFileSync(join(dir, "package.json"), manifest);

  return dir;
}

test("reads 2.3.1 from the tag v2.3.1", () => {
  assert.equal(versionOf("v2.3.1"), "2.3.1");
});

for (const tag of ["2.3.1", "v2.3", "v2.3.1-rc.1", "sdk-v2.3.1", ""]) {
  test(`refuses the tag "${tag}", which is not vX.Y.Z`, () => {
    assert.throws(() => versionOf(tag), {
      message: `${tag} is not a release tag: expected vX.Y.Z`,
    });
  });
}

test("names latest for 2.3.1 over 2.3.0 and 2.2.9, for a first release, and for a version npm already holds as its highest", () => {
  assert.deepEqual(
    [
      distTagOf("2.3.1", ["2.3.0", "2.2.9"]),
      distTagOf("2.3.1", []),
      distTagOf("2.3.1", ["2.3.1"]),
      distTagOf("2.10.0", ["2.9.9"]),
    ],
    ["latest", "latest", "latest", "latest"],
  );
});

test("names release-2.2 for 2.2.10 while 2.3.0 is out, and release-1.9 while 2.0.0 is", () => {
  assert.deepEqual(
    [distTagOf("2.2.10", ["2.2.9", "2.3.0"]), distTagOf("1.9.4", ["2.0.0"])],
    ["release-2.2", "release-1.9"],
  );
});

test("reads npm's answer as a list or one version as a string, dropping prereleases, and its 404 as a package never published", () => {
  assert.deepEqual(
    [
      releasedFrom('["2.3.0", "2.3.1", "3.0.0-rc.1"]'),
      releasedFrom('"2.3.0"\n'),
      releasedFrom("[]"),
      releasedFrom('{"error":{"code":"E404","summary":"Not Found"}}'),
    ],
    [["2.3.0", "2.3.1"], ["2.3.0"], [], []],
  );
});

for (const [answer, said] of [
  ['{"error":{"code":"E500"}}', '{"error":{"code":"E500"}}'],
  ["", "nothing"],
  ["  \n", "nothing"],
  ["{}", "{}"],
]) {
  test(`refuses npm's answer ${JSON.stringify(answer)}, which names no released versions`, () => {
    assert.throws(() => releasedFrom(answer), {
      message: `npm did not answer with the released versions: ${said}`,
    });
  });
}

test("stamp leaves the manifest alone when npm's answer is an error other than its 404, or is missing", () => {
  const dir = packageDir();

  assert.throws(
    () =>
      run(["stamp", dir, "v2.3.1"], { RELEASED: '{"error":{"code":"E500"}}' }),
    {
      message:
        'npm did not answer with the released versions: {"error":{"code":"E500"}}',
    },
  );
  assert.throws(() => run(["stamp", dir, "v2.3.1"], {}), {
    message: "npm did not answer with the released versions: nothing",
  });
  const manifest = readFileSync(join(dir, "package.json"), "utf8");

  rmSync(dir, { recursive: true });
  assert.equal(manifest, MANIFEST);
});

test("stamps 2.3.1 over 0.0.0 and keeps every other byte of the manifest", () => {
  assert.equal(stamped(MANIFEST, "2.3.1"), MANIFEST.replace("0.0.0", "2.3.1"));
});

test("names the package, its version and the tag when the manifest is at 0.0.0 and the tag is v2.3.1, and nothing when they agree", () => {
  assert.deepEqual(
    [mismatch(MANIFEST, "v2.3.1"), mismatch(MANIFEST, "v0.0.0")],
    [
      "@re-cinq/lore-sdk is at 0.0.0 but the tag is v2.3.1: stamp the manifest from the tag before publishing",
      null,
    ],
  );
});

test("stamp writes 2.3.1 into package.json and prints skip=false and dist_tag=latest when npm holds 2.3.0", () => {
  const dir = packageDir();
  const printed = run(["stamp", dir, "v2.3.1"], { RELEASED: '["2.3.0"]' });
  const { version } = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  );

  rmSync(dir, { recursive: true });
  assert.deepEqual(
    { printed, version },
    { printed: "skip=false\ndist_tag=latest", version: "2.3.1" },
  );
});

test("stamp prints skip=true when npm already holds 2.3.1, and latest for a package npm answers 404 for", () => {
  const dir = packageDir();
  const held = run(["stamp", dir, "v2.3.1"], {
    RELEASED: '["2.3.1", "2.4.0"]',
  });
  const first = run(["stamp", dir, "v2.3.1"], {
    RELEASED: '{"error":{"code":"E404"}}',
  });

  rmSync(dir, { recursive: true });
  assert.deepEqual(
    [held, first],
    ["skip=true\ndist_tag=release-2.3", "skip=false\ndist_tag=latest"],
  );
});

test("stamp leaves the manifest alone for a tag that is no release", () => {
  const dir = packageDir();

  assert.throws(() => run(["stamp", dir, "main"], { RELEASED: "[]" }), {
    message: "main is not a release tag: expected vX.Y.Z",
  });
  const manifest = readFileSync(join(dir, "package.json"), "utf8");

  rmSync(dir, { recursive: true });
  assert.equal(manifest, MANIFEST);
});

test("check passes a manifest stamped from the tag and fails one that is not", () => {
  const dir = packageDir();

  assert.throws(() => run(["check", dir, "v2.3.1"], {}), {
    message:
      "@re-cinq/lore-sdk is at 0.0.0 but the tag is v2.3.1: stamp the manifest from the tag before publishing",
  });
  run(["stamp", dir, "v2.3.1"], { RELEASED: "[]" });
  const passed = run(["check", dir, "v2.3.1"], {});

  rmSync(dir, { recursive: true });
  assert.equal(passed, `${join(dir, "package.json")} matches v2.3.1`);
});

test("refuses a command it does not have", () => {
  assert.throws(() => run(["publish", ".", "v2.3.1"], {}), {
    message: "usage: stamp-npm-version.mjs stamp|check <package dir> <tag>",
  });
});

test("run as a command, prints the refusal after [lore] on stderr and exits 1; a check that passes exits 0", () => {
  const dir = packageDir();
  const command = (tag) =>
    spawnSync(
      process.execPath,
      ["scripts/ci/stamp-npm-version.mjs", "check", dir, tag],
      {
        encoding: "utf8",
      },
    );
  const [refused, passed] = [command("v2.3.1"), command("v0.0.0")];

  rmSync(dir, { recursive: true });
  assert.deepEqual(
    {
      refused: [refused.status, refused.stdout, refused.stderr],
      passed: [passed.status, passed.stderr],
    },
    {
      refused: [
        1,
        "",
        "[lore] @re-cinq/lore-sdk is at 0.0.0 but the tag is v2.3.1: stamp the manifest from the tag before publishing\n",
      ],
      passed: [0, ""],
    },
  );
});
