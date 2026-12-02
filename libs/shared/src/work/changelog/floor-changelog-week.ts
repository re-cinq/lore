// Starts one repository's week on the floor's weekly-changelog line (specs/repo-changelog): by the Monday tick, or by hand from the Changelog tab for a week left without an introduction.
import type { StartedRun } from "@re-cinq/floor-client";
import { scheduleStart, valueItem } from "../../outbound/floor/floor-items.js";
import type { FloorRuns } from "../../outbound/project/runs/runs.js";

const WEEKLY_CHANGELOG_LINE = "weekly-changelog";

export interface RepoWeek {
  repo: string;
  week: string;
}

/** Keyed on the repo and the week, so a second start joins an open run instead of starting another; the store overwrites the week's row. */
export function startChangelogWeek(
  runs: Pick<FloorRuns, "start">,
  { repo, week }: RepoWeek,
): Promise<StartedRun> {
  return runs.start(WEEKLY_CHANGELOG_LINE, {
    startItems: {
      changelog_key: valueItem(`${repo}:${week}`),
      changelog_repo: valueItem(repo),
      week_key: valueItem(week),
      ...scheduleStart(),
    },
  });
}
