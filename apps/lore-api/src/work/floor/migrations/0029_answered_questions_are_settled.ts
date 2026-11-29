// A person answered every open question of a plan and approved it without a Refine, and the spec writers wrote all seven back as open, so the Q&A gate failed the same seven in every round (2026-11-28). The section a writer is handed now marks a question settled, with its answer, or open, and the four spec agents are told a settled answer is written as a requirement.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("spec-analysis", "spec-analysis.md");
  await updatePrompt("spec-draft", "spec-draft.md");
  await updatePrompt("spec-write", "spec-write.md");
  await updatePrompt("spec-rework", "spec-rework.md");
};
