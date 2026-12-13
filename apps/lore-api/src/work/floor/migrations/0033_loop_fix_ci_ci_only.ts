// loop-fix-ci handles CI failures only; Lore's review findings go to loop-fix-review.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("loop-fix-ci", "loop-fix-ci.md");
};
