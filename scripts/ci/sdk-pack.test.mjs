import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Needs the SDK built, as the quick checks do before they run the script tests.
const [{ files }] = JSON.parse(
  execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--workspace", "@re-cinq/lore-sdk"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ),
);
const packed = files.map(({ path }) => path);

test("packs dist, the manifest, the README and the licence, and nothing else", () => {
  assert.deepEqual(
    packed.filter((path) => !path.startsWith("dist/")).toSorted(),
    ["LICENSE", "README.md", "package.json"],
  );
});

test("packs the four entries and the command, and no test, fixture, example or source file", () => {
  const entries = [
    "dist/index.js",
    "dist/routes.js",
    "dist/station/index.js",
    "dist/testing.js",
    "dist/bin.js",
  ];

  assert.deepEqual(
    {
      entries: entries.filter((entry) => !packed.includes(entry)),
      strays: packed.filter((path) =>
        /\.(test|fixtures)\.|^(src|examples|scripts)\//.test(path),
      ),
    },
    { entries: [], strays: [] },
  );
});
