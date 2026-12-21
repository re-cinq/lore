import { textResult } from "../shared/deps.js";
import { walkRepoPages } from "../repo/list-repos.js";

type ToolText = ReturnType<typeof textResult>;

/** Runs `work` with the repository as Lore has it onboarded. GitHub names a repository whatever the case, and lore-api keeps a plan under the name it was made with, so a plan made as `Acme/Shop` would be missing from the list of `acme/shop`: the plan tools ask with the one spelling Lore holds. */
export async function withOnboardedRepo(
  repo: string,
  work: (repo: string) => Promise<ToolText>,
): Promise<ToolText> {
  const walked = await walkRepoPages();

  if ("failure" in walked) {
    return walked.failure;
  }
  const held = walked.repos.find(
    (onboarded) => onboarded.full_name.toLowerCase() === repo.toLowerCase(),
  );

  return held
    ? work(held.full_name)
    : textResult(
        `${repo} is not onboarded into Lore, or you cannot see it. lore_list_repos lists the repositories you can plan in.`,
      );
}
