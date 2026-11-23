import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const HOLD_GUARD = "vars.LORE_PACK_PUBLISH_HOLD != 'true'";

function jobOf(workflowFile, jobName) {
  const workflow = parse(
    readFileSync(`.github/workflows/${workflowFile}`, "utf8"),
  );

  return workflow.jobs[jobName];
}

test("pack-publish.yml holds its publish job while LORE_PACK_PUBLISH_HOLD is true", () => {
  assert.ok(jobOf("pack-publish.yml", "publish").if.includes(HOLD_GUARD));
});

test("release.yml holds its pack-tag job while LORE_PACK_PUBLISH_HOLD is true", () => {
  assert.ok(jobOf("release.yml", "pack-tag").if.includes(HOLD_GUARD));
});
