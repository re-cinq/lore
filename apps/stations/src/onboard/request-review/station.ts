// Asks the code-review line for a review of a pull request a Lore line opened. Asked for by name because that line starts on its own only for pull requests a person opened.

import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import { reviewStartDeps } from "@re-cinq/lore-shared/review/review-start-deps.js";
import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  startReview,
  type StartReviewInput,
} from "@re-cinq/lore-shared/review/floor-review-start.js";
import { projectFor } from "../../outbound/project-boot.js";

export interface RequestReviewDeps {
  startReview(input: StartReviewInput): Promise<string | null>;
}

const productionDeps: RequestReviewDeps = {
  startReview: async (input) => {
    return startReview(
      await reviewStartDeps(await projectFor(input.repo)),
      input,
    );
  },
};

export function requestReviewHandle(deps: RequestReviewDeps): Handle {
  return async ({ needs }) => {
    try {
      await deps.startReview({
        ...parsePullRequestUrl(needs.pr_url, githubHost()),
        autoReview: true,
        forced: true,
      });

      return { outcome: "success" };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** The same station under the name each line's pipeline file declares it by. */
export function startRequestReviewStation(
  name = "onboard-request-review",
): RunningStation {
  return defineStation(name, requestReviewHandle(productionDeps));
}
