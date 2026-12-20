// plan-analyze reads the Refine ask as a list of sections and refines every one.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("plan-analyze", "plan-analyze.md");
};
