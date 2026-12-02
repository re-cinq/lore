// Starts one repository's release on the floor's release line (specs/scheduled-releases): by the release tick on a repository's schedule, or by hand from the Release now button.
import type { StartedRun } from "@re-cinq/floor-client";
import { scheduleStart, valueItem } from "../../outbound/floor/floor-items.js";
import type { FloorRuns } from "../../outbound/project/runs/runs.js";

const RELEASE_LINE = "release";

export interface ReleaseHead {
  repo: string;
  sha: string;
}

/** Keyed on the repo and its head commit, so a second start for the same commit joins the open run instead of starting another. */
export function startRelease(
  runs: Pick<FloorRuns, "start">,
  { repo, sha }: ReleaseHead,
): Promise<StartedRun> {
  return runs.start(RELEASE_LINE, {
    startItems: {
      release_key: valueItem(`${repo}:${sha}`),
      release_repo: valueItem(repo),
      ...scheduleStart(),
    },
  });
}
