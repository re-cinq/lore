// Opens (or finds) the DRAFT pull request of a ticket the implementation loop works on. A draft, so CI has a target and the code-review line stays quiet while the rounds are still pushing.

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { clampPrTitle, prFooter } from "@re-cinq/lore-shared";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  ensurePull,
  type PullOpener,
} from "@re-cinq/lore-shared/project/pulls/ensure-pull.js";
import type {
  PullDraft,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { projectFor } from "../../outbound/project-boot.js";
import { pipeline } from "../../outbound/queues.js";
import {
  draftBody,
  missingSections,
  findPullRequestTemplate,
  requiredSections,
} from "../pr-sections.js";

/** The opener, plus the body rewrite a reused draft may need. */
export type LoopPullOpener = PullOpener & {
  update(number: number, fields: { body: string }): Promise<unknown>;
};

export interface OpenLoopPrDeps {
  pulls(repo: string): Promise<LoopPullOpener>;
  /** The branch the repository's pull requests target. */
  defaultBranch(repo: string): Promise<string>;
  /** The repository's pull request template on its default branch, or null when it has none. */
  template(repo: string): Promise<string | null>;
  /** Writes the pull request onto the run's task, where the run page reads it: a value a station produces stays inside the floor. */
  recordPr(taskId: string, pr: PullRef): Promise<void>;
}

const productionDeps: OpenLoopPrDeps = {
  pulls: async (repo) => (await projectFor(repo)).pulls,
  defaultBranch: async (repo) => (await projectFor(repo)).repo.defaultBranch(),
  template: async (repo) =>
    findPullRequestTemplate((await projectFor(repo)).repo),
  recordPr: (taskId, pr) =>
    pipeline().taskQueue.setColumns(taskId, {
      pr_url: pr.url,
      pr_number: pr.number,
    }),
};

/** GitHub's refusal to open a pull request from a branch that holds nothing its base lacks. */
const NOTHING_TO_OPEN = /no commits between/i;

/** The needs this station reads; the issue's title and number are absent on a run started by hand. */
type LoopPrNeeds = Partial<Record<"issue_title" | "issue_number", string>> & {
  target: string;
  task_id: string;
};

export function openLoopPrHandle(deps: OpenLoopPrDeps): Handle {
  return async ({ needs }) => {
    const ticket = needs as LoopPrNeeds;
    const { repo, branch } = parseGitRef(ticket.target);

    try {
      const pr = await openAndRecordLoopPr(deps, { repo, branch }, ticket);

      return { outcome: "success", produced: { pr_url: pr.url } };
    } catch (err) {
      return { outcome: "failed", error: refusalOf(err, branch) };
    }
  };
}

async function openAndRecordLoopPr(
  deps: OpenLoopPrDeps,
  { repo, branch }: { repo: string; branch: string },
  ticket: LoopPrNeeds,
): Promise<PullRef> {
  const pulls = await deps.pulls(repo);
  const template = await deps.template(repo);
  const base = await deps.defaultBranch(repo);
  const draft = draftOf(branch, ticket, template, base);
  const pr = await ensurePull(pulls, branch, draft, (open) =>
    completeDraft(pulls, open, draft, template),
  );

  await deps.recordPr(ticket.task_id, pr);

  return pr;
}

function draftOf(
  branch: string,
  ticket: LoopPrNeeds,
  template: string | null,
  base: string,
): PullDraft {
  const issueNumber = Number(ticket.issue_number) || null;

  return {
    title: ticket.issue_title
      ? clampPrTitle(ticket.issue_title)
      : `lore: ${branch}`,
    body:
      draftBody(template, branch) +
      prFooter({ issueNumber, taskId: ticket.task_id }),
    base,
    draft: true,
  };
}

/** A draft opened before the sections were required still carries a one-line body; it gets the draft body, so the repository's check passes on the next push. A pull request already out of draft, or one that has every section, is left alone. */
async function completeDraft(
  pulls: LoopPullOpener,
  open: PullRef,
  draft: PullDraft,
  template: string | null,
): Promise<void> {
  const lacking = missingSections(open.body ?? "", requiredSections(template));

  if (!open.draft || lacking.length === 0) {
    return;
  }
  await pulls.update(open.number, { body: draft.body });
}

function refusalOf(err: unknown, branch: string): string {
  return NOTHING_TO_OPEN.test(errorMessage(err))
    ? `the step before pushed nothing: ${branch} has no commits, so no pull request could be opened`
    : errorMessage(err);
}

export function startOpenLoopPrStation(): RunningStation {
  return defineStation("loop-open-pr", openLoopPrHandle(productionDeps));
}
