// Binds the auto-merge tick to the ports this process holds (composition root).
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  autoMergeStartItems,
  floorRepoOf,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import { everyFloorRun } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import { loreReviewVerdict } from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import { startLine } from "@re-cinq/lore-shared/review/floor-line-start.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { projectFor } from "../../outbound/project-boot.js";
import { settings } from "../../outbound/queues.js";
import {
  autoMergeTick,
  enabledMergeRepos,
  type WorkedPulls,
} from "./auto-merge-tick.js";
import { outsideFailureReader } from "./outside-failure-reader.js";
import { workedPullsOf } from "./worked-pulls.js";

export const NO_FLOOR =
  "no external floor configured: the floor walks auto-merge";

const LINE = "auto-merge";

export async function runAutoMergeTick(): Promise<string> {
  if (!floorConfigured()) {
    return NO_FLOOR;
  }

  return autoMergeTick({
    repos: async () =>
      enabledMergeRepos(await settings().onboardedRepoSettings()),
    openPulls: async (repo) => (await projectFor(repo)).pulls.list(),
    reviewPassed,
    workedPulls,
    failedOutside,
    now: Date.now,
    start: startRun,
  });
}

async function reviewPassed(repo: string, pull: PullRef): Promise<boolean> {
  if (pull.headSha === undefined) {
    return false;
  }
  const checks = await (await projectFor(repo)).pulls.listChecks(pull.headSha);

  return loreReviewVerdict(checks) === "approved";
}

/** How many of the loop's runs a tick reads per page; every page is read. */
const RUNS_READ = 100;

async function workedPulls(repo: string): Promise<WorkedPulls> {
  const loopRuns = await everyFloorRun(
    floorClient().runs,
    { repo: floorRepoOf(repo), line: LINE },
    { limit: RUNS_READ, maxPages: Infinity },
  );

  return workedPullsOf(loopRuns);
}

const failedOutside = outsideFailureReader((query) =>
  floorClient().stationRuns.list(query),
);

async function startRun(repo: string, pull: PullRef): Promise<void> {
  await startLine(floorClient().lines, LINE, {
    repo: floorRepoOf(repo),
    startItems: autoMergeStartItems(repo, pull),
  });
}
