// spec-tickets ticketed a spec's own template rules, owners and sign-offs, and blocked tickets on choices the code already answered (re-cinq/lore-security#3289). The decompose prompt now lists statements about the document under not_ticketed, decides from the code what it answers on an Assumed: line, and never gives a task a person confirming as its acceptance.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("spec-tickets-decompose", "spec-tickets-decompose.md");
};
