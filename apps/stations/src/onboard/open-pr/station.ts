// Opens (or finds) the one pull request an onboarding produces and records it on the repository, which is what the onboard guard and the merge-check sweep read. A branch with nothing on it is a setup that is already current: no pull request, the repository counts as onboarded (no merge will ever say so, and the implementation loop picks only onboarded repos), and the run ends there.

import {
  defineStation,
  type Handle,
  type Report,
  type RunningStation,
} from "@re-cinq/floor-station";
import { prFooter } from "@re-cinq/lore-shared";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import { projectFor } from "../../outbound/project-boot.js";
import { settings } from "../../outbound/queues.js";
import {
  afterStarterCheck,
  starterCheck,
  targetRepoOf,
  type StarterCheck,
} from "../starter-check.js";

export interface OpenOnboardPrDeps {
  pulls(repo: string): Promise<PullOpener>;
  /** The branch the repository's pull requests target. */
  defaultBranch(repo: string): Promise<string>;
  recordOnboardingPr(repo: string, url: string): Promise<void>;
  markOnboarded(repo: string): Promise<void>;
}

const productionDeps: OpenOnboardPrDeps = {
  pulls: async (repo) => (await projectFor(repo)).pulls,
  defaultBranch: async (repo) => (await projectFor(repo)).repo.defaultBranch(),
  recordOnboardingPr: (repo, url) => settings().setOnboardingPrUrl(repo, url),
  markOnboarded: async (repo) => {
    const record = await settings().record(repo);

    enforceTrue(record, Error, `no lore.repos row for ${repo}`);
    await settings().markOnboardingMergedById(record.id);
  },
};

const WHY =
  "## Why\n\nOnboards this repository to Lore: the workflows and templates Lore keeps current, and the repository-specific files written from the onboarding ticket.";

const WHAT_CHANGED =
  "## What Changed\n\nAdded Lore's standard workflows, templates, and repository-specific configuration files to this repository.";

const TESTING =
  "## Testing\n\nThe generated files and workflows have been reviewed for correctness before this pull request was opened. Build verification follows in the next step.";

const ALTERNATIVES =
  "## Alternatives Considered\n\nSkipping onboarding would leave this repository without Lore's context infrastructure, shared conventions, and automated workflows.";

const ADR_ARCH =
  "## ADRs & Architecture\n\nThis onboarding follows the standard Lore onboarding process documented in `specs/4-ux-repo-onboarding`.";

/** GitHub's refusal to open a pull request from a branch that holds nothing its base lacks. */
const NOTHING_TO_OPEN = /no commits between/i;

const ALREADY_CURRENT: Report = { outcome: "changes_requested" };

interface Onboarding {
  /** The name the run was started on, which the repository's row holds. */
  repo: string;
  /** The name GitHub gives the repository now, on which the pull request is opened. */
  githubRepo: string;
  branch: string;
  taskId: string;
  attention: string;
}

/** `githubRepo` is left out by a caller that knows the repository under one name only. */
export function openOnboardPrHandle(
  deps: OpenOnboardPrDeps,
  githubRepo?: string,
): Handle {
  return async ({ needs }) => {
    const named = onboardingOf(needs);
    const onboarding = { ...named, githubRepo: githubRepo ?? named.repo };

    try {
      return await opened(deps, onboarding);
    } catch (err) {
      if (!NOTHING_TO_OPEN.test(errorMessage(err))) {
        return { outcome: "failed", error: errorMessage(err) };
      }
      await deps.markOnboarded(onboarding.repo);

      return ALREADY_CURRENT;
    }
  };
}

function onboardingOf(
  needs: Record<string, string>,
): Omit<Onboarding, "githubRepo"> {
  return {
    ...parseGitRef(needs.target),
    taskId: needs.task_id,
    attention: attentionOf(needs),
  };
}

/** `attention` is an optional need, so a brief may carry none. */
function attentionOf(needs: Partial<Record<string, string>>): string {
  return needs.attention ?? "";
}

async function opened(
  deps: OpenOnboardPrDeps,
  onboarding: Onboarding,
): Promise<Report> {
  const { repo, githubRepo, branch } = onboarding;
  const pr = await ensurePull(await deps.pulls(githubRepo), branch, {
    title: `lore: onboard ${githubRepo}`,
    body: prBody(onboarding),
    base: await deps.defaultBranch(githubRepo),
  });

  await deps.recordOnboardingPr(repo, pr.url);

  return { outcome: "success", produced: { pr_url: pr.url } };
}

function prBody({ attention, taskId }: Onboarding): string {
  const sections = [
    WHY,
    WHAT_CHANGED,
    TESTING,
    ALTERNATIVES,
    ADR_ARCH,
    attention,
  ].filter((section) => section !== "");

  return sections.join("\n\n") + prFooter({ taskId });
}

/** The station as it runs: the run's starter is checked before a pull request is opened or the repository marked onboarded, and the pull request is opened on the name the check read from GitHub (#4341). */
export function checkedOpenOnboardPrHandle(
  deps: OpenOnboardPrDeps,
  check: StarterCheck,
): Handle {
  return afterStarterCheck(check, targetRepoOf, (githubRepo) =>
    openOnboardPrHandle(deps, githubRepo),
  );
}

export function startOpenOnboardPrStation(): RunningStation {
  return defineStation(
    "onboard-open-pr",
    checkedOpenOnboardPrHandle(productionDeps, starterCheck),
  );
}
