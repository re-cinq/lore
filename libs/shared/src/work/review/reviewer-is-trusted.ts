/** Whether a reviewer or a commenter may start work on a pull request (`specs/external-floor` FR4.11a). */
import { hasWriteLevel } from "./author-has-write.js";
import { isBotActor, isTrustedReviewer } from "./code-review-decisions.js";

/** What GitHub reports for an organization member whose membership is private: it never says MEMBER of them to an App. */
const ASSOCIATIONS_TO_CONFIRM = ["CONTRIBUTOR", "NONE"];

export interface ReviewerTrustDeps {
  /** GitHub's collaborator permission of a login on the repository, asked through the repository's installation; absent where no lookup is wired. */
  permissionOf?(repo: string, login: string): Promise<string>;
}

export interface Reviewer {
  login: string;
  /** GitHub's `author_association` on the review or the comment. */
  association: string;
}

/** OWNER, MEMBER and COLLABORATOR are trusted on GitHub's word. A CONTRIBUTOR or NONE is trusted only when the App confirms write, maintain or admin on the repository; a failed lookup is not. A bot and a missing login are never trusted, whatever their association. */
export async function reviewerIsTrusted(
  deps: ReviewerTrustDeps,
  repo: string,
  reviewer: Reviewer,
): Promise<boolean> {
  if (!reviewer.login || isBotActor(reviewer.login)) {
    return false;
  }

  if (isTrustedReviewer(reviewer.association)) {
    return true;
  }

  return confirmedByPermission(deps, repo, reviewer);
}

async function confirmedByPermission(
  deps: ReviewerTrustDeps,
  repo: string,
  reviewer: Reviewer,
): Promise<boolean> {
  if (!deps.permissionOf || !needsConfirming(reviewer)) {
    return false;
  }

  try {
    return hasWriteLevel(await deps.permissionOf(repo, reviewer.login));
  } catch (error) {
    console.warn(
      `[lore] reviewer trust: ${repo}: permission of ${reviewer.login} not read, treated as untrusted: ${error instanceof Error ? error.message : String(error)}`,
    );

    return false;
  }
}

function needsConfirming(reviewer: Reviewer): boolean {
  return ASSOCIATIONS_TO_CONFIRM.includes(reviewer.association);
}
