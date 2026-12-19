import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// lore:validates specs/npx-install/spec.md#FR-024
test("lore-statusline.sh and the lore-help skill read ~/.lore/installed.json", () => {
  const statusline = read("scripts/lore-statusline.sh");

  assert.match(statusline, /~\/\.lore\/bin\/lore-statusline\.sh/);
  assert.match(statusline, /\.lore\/installed\.json/);
  assert.match(
    read(".claude/skills/lore-help/SKILL.md"),
    /~\/\.lore\/installed\.json/,
  );
});
