// The six review agents run on Gemini, so a Gemini outage or a spent quota failed every review (2026-12-13). Each now names claude-sonnet-5-5 as its model_fallback, which the floor runs the visit on, once, when the Gemini CLI fails; a floor that already holds them gets the fallback here and keeps its model and prices.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updateModelFallback }) => {
  for (const agent of [
    "review-story",
    "review-implementation",
    "review-issue",
    "review-docs",
    "code-review",
    "code-review-recheck",
  ]) {
    await updateModelFallback(agent, `${agent}.md`);
  }
};
