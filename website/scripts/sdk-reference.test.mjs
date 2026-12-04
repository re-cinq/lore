import { test } from "node:test";
import assert from "node:assert/strict";
import { entryPoints, sdkEntryPoints } from "./sdk-reference.mjs";

test("writes the reference from index, routes, station and testing, the four entries the SDK's manifest exports", () => {
  assert.deepEqual(sdkEntryPoints(), [
    "../libs/sdk/src/index.ts",
    "../libs/sdk/src/routes.ts",
    "../libs/sdk/src/station/index.ts",
    "../libs/sdk/src/testing.ts",
  ]);
});

test("reads src/loops/index.ts for an entry whose types are ./dist/loops/index.d.ts", () => {
  const manifest = {
    exports: { "./loops": { types: "./dist/loops/index.d.ts" } },
  };

  assert.deepEqual(entryPoints(manifest), ["../libs/sdk/src/loops/index.ts"]);
});

test("refuses the entry ./loops whose types are ./types/loops.d.ts, outside ./dist", () => {
  const manifest = { exports: { "./loops": { types: "./types/loops.d.ts" } } };

  assert.throws(
    () => entryPoints(manifest),
    new Error(
      "the SDK entry ./loops names no built types under ./dist: ./types/loops.d.ts",
    ),
  );
});

test("refuses the entry ./package.json, exported as a plain path, and the entry ./loops with no types among its conditions", () => {
  assert.throws(
    () => entryPoints({ exports: { "./package.json": "./package.json" } }),
    new Error(
      "the SDK entry ./package.json names no built types under ./dist: it names no types",
    ),
  );
  assert.throws(
    () =>
      entryPoints({ exports: { "./loops": { default: "./dist/loops.js" } } }),
    new Error(
      "the SDK entry ./loops names no built types under ./dist: it names no types",
    ),
  );
});
