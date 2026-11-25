import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const listed = () =>
  JSON.parse(
    execFileSync("node", ["libs/shared/scripts/trace/list-files.mjs"], {
      encoding: "utf-8",
    }),
  );

test("list-files names the traced packages' test files and nothing outside their src", () => {
  const files = listed();

  assert.ok(
    files.includes("libs/shared/src/domain/test-command-manifest.test.ts"),
  );
  assert.ok(files.includes("apps/web-ui/src/lib/live-fetch.test.ts"));
  assert.deepEqual(
    files.filter(
      (file) =>
        !/^(libs|apps)\/[^/]+\/src\/.+\.(test|spec)\.[cm]?[jt]sx?$/.test(file),
    ),
    [],
  );
});
