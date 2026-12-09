// Asks the code-review line for a review of a pull request a Lore line opened. Asked for by name because that line starts on its own only for pull requests a person opened.

import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import { reviewStartDeps } from "@re-cinq/lore-shared/review/review-start-deps.js";
import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  startReview,
  type StartReviewInput,
} from "@re-cinq/lore-shared/review/floor-review-start.js";
import { projectFor } from "../../outbound/project-boot.js";
import {
  afterStarterCheck,
  starterCheck,
  type StarterCheck,
} from "../starter-check.js";

export interface RequestReviewDeps {
  /** GitHub is asked on `input.repo`. `storedAs`, when the caller knows it, is the name the repository's row holds, on which the review's run is started (#4341). */
  startReview(
    input: StartReviewInput,
    storedAs?: string,
  ): Promise<string | null>;
}

const productionDeps: RequestReviewDeps = {
  startReview: async (input, storedAs = input.repo) => {
    const onGithub = await projectFor(input.repo);
    const runs =
      storedAs === input.repo
        ? onGithub.runs
        : (await projectFor(storedAs)).runs;

    const { pulls, issues, repo } = onGithub;

    return startReview(
      await reviewStartDeps({ pulls, issues, repo, runs }),
      input,
    );
  },
};

/** The two names the onboard line's station knows the repository by; another line's station knows only the pull request's. */
interface Names {
  githubRepo: string;
  storedAs?: string;
}

export function requestReviewHandle(
  deps: RequestReviewDeps,
  names?: (needs: Record<string, string>) => Names,
): Handle {
  return async ({ needs }) => {
    try {
      const pull = parsePullRequestUrl(needs.pr_url, githubHost());
      const { githubRepo, storedAs } = names?.(needs) ?? {
        githubRepo: pull.repo,
      };

      await deps.startReview(
        { ...pull, repo: githubRepo, autoReview: true, forced: true },
        storedAs,
      );

      return { outcome: "success" };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** The onboard line's station: the run's starter is checked before the review is asked for, and the pull request is read, and the review announced, on the name the check read from GitHub for the repository's id, whatever name the pull request's URL holds (#4341). */
export function checkedRequestReviewHandle(
  deps: RequestReviewDeps,
  check: StarterCheck,
): Handle {
  return afterStarterCheck(check, startedOn, (githubRepo) =>
    requestReviewHandle(deps, (needs) => ({
      githubRepo,
      storedAs: startedOn(needs),
    })),
  );
}

/** The name the run was started on, which the repository's row holds: the run's `target`, or, for a run of the line as it was before the station was bound to it, the name in the pull request's URL. */
function startedOn(needs: Partial<Record<string, string>>): string {
  return needs.target === undefined
    ? parsePullRequestUrl(needs.pr_url ?? "", githubHost()).repo
    : parseGitRef(needs.target).repo;
}

export function startOnboardRequestReviewStation(): RunningStation {
  return defineStation(
    "onboard-request-review",
    checkedRequestReviewHandle(productionDeps, starterCheck),
  );
}

/** The same station under the name another line's pipeline file declares it by; the onboard line starts its own, checked, above. */
export function startRequestReviewStation(name: string): RunningStation {
  return defineStation(name, requestReviewHandle(productionDeps));
}
