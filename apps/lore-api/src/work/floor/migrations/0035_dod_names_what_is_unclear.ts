// loop-dod ends an unclear ticket on story_unclear, rule_unclear or decision_needed, not on changes_requested.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("loop-dod", "loop-dod.md");
};
