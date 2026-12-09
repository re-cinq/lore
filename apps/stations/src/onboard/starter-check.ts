// The check every onboard station that writes as the App makes first (#4341): the person's permission was read when their request was served, the App writes later, so each station reads again whether the repository is still the one the onboarding was queued for, whether the App's installation holds it, and whether the starter still has write.

import type { Handle, Report } from "@re-cinq/floor-station";
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import { onboardInstallationProblem } from "@re-cinq/lore-shared/onboard/onboard-installation.js";
import {
  checkOnboardStarter,
  type OnboardRun,
  type OnboardStarterCheck,
} from "@re-cinq/lore-shared/onboard/onboard-starter-check.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import { installationIdFor } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import { githubInstallations } from "../outbound/queues.js";

export type StarterCheck = (run: OnboardRun) => Promise<OnboardStarterCheck>;

/** Reads `lore.run_starts` and asks GitHub, as the App, at the moment it is called. */
export const starterCheck: StarterCheck = (run) => {
  const github = new PlatformGitHub(process.env, githubInstallations());

  return checkOnboardStarter(
    {
      runStart: (runId) => new PgRunStartStore(getPool()).startOf(runId),
      githubRepo: (repo) => github.repoNamedOnGithub(repo),
      installationProblem: (repo) => installationProblem(github, repo),
      permissionOf: (repo, userId) => github.permissionOfUserId(repo, userId),
    },
    run,
  );
};

function installationProblem(
  github: PlatformGitHub,
  repo: string,
): Promise<string | null> {
  return onboardInstallationProblem(
    {
      appConfigured: Boolean(process.env.GITHUB_APP_ID),
      expectedInstallationId: async (name) =>
        (await installationIdFor(githubInstallations(), name, process.env)) ??
        process.env.GITHUB_APP_INSTALLATION_ID,
      installationOfRepo: (name) => github.installationOfRepo(name),
    },
    repo,
  );
}

/** The repository of a station bound to the run's `target`. */
export function targetRepoOf(needs: Record<string, string>): string {
  return parseGitRef(needs.target).repo;
}

/** The station as it runs on the name GitHub gives the repository now: every GitHub call it makes is on that name, and the name the run was started on is kept for the row, the task and the audit rows. */
export type CheckedStation = (githubRepo: string) => Handle;

/** The station runs only after the check passed, on the name the check read from GitHub; a refusal, and a check that could not be made, fail it with the reason, having written nothing. */
export function afterStarterCheck(
  check: StarterCheck,
  repoOf: (needs: Record<string, string>) => string,
  station: CheckedStation,
): Handle {
  return async (brief, tools) => {
    const verdict = await verdictOf(check, {
      runId: brief.runId,
      needs: brief.needs,
      repoOf,
    });

    return "outcome" in verdict
      ? verdict
      : station(verdict.githubRepo)(brief, tools);
  };
}

interface Visit {
  runId: string;
  needs: Record<string, string>;
  repoOf: (needs: Record<string, string>) => string;
}

async function verdictOf(
  check: StarterCheck,
  { runId, needs, repoOf }: Visit,
): Promise<Report | { githubRepo: string }> {
  try {
    const verdict = await check({ repo: repoOf(needs), runId });

    return verdict.ok
      ? { githubRepo: verdict.githubRepo }
      : { outcome: "failed", error: verdict.reason };
  } catch (err) {
    return {
      outcome: "failed",
      error: `the run's starter could not be checked: ${errorMessage(err)}`,
    };
  }
}
