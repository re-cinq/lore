// A merged spec, told to the spec-tickets line: each specs/<name>/spec.md the pull request changed gets a run that files its tickets. The retry and dead-lettering are the bus's, so a floor out of reach costs a late start and not a lost one.
import { z } from "zod";
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { floorClient } from "@re-cinq/lore-shared/floor/floor-client.js";
import { githubPullUrl } from "@re-cinq/lore-shared/github-host.js";
import { specTicketsEnabled } from "@re-cinq/lore-shared/loops/loop-enabled.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import type { PullFileChange } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { PgSpecTicketsSkips } from "@re-cinq/lore-shared/project/spec-tickets-skips/spec-tickets-skips-pg.js";
import {
  type ChangedFile,
  describeSkip,
  openSpecTicketRunsOf,
  type OpenSpecTicketsRun,
  startSpecTicketRunsWithSkip,
  type SpecMerge,
  type SpecTicketsDeps,
  type SpecTicketsSkip,
} from "@re-cinq/lore-shared/spec-tickets/floor-spec-tickets.js";
import { SPEC_TICKETS_LINE } from "@re-cinq/lore-shared/loops/sections/spec-tickets-sections.js";
import { projectFor, runsOf } from "../outbound/project-boot.js";

const PR_CLOSED = "github.pull_request.closed";

export const FLOOR_SPEC_TICKETS_EVENTS: readonly string[] = [PR_CLOSED];

export type RecordedSkip = SpecTicketsSkip & {
  repo: string;
  prNumber: number;
};

export interface FloorSpecTicketsDeps {
  tickets(repo: string): Promise<SpecTicketsDeps>;
  recordSkip?(skip: RecordedSkip): Promise<void>;
}

export function floorSpecTicketsHandlers(
  deps: FloorSpecTicketsDeps,
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([[PR_CLOSED, onPrClosed(deps)]]);
}

function onPrClosed(deps: FloorSpecTicketsDeps): EventHandler {
  return async (params) => {
    const merge = specMergeOf(params);

    if (!merge) {
      return;
    }
    await handleMergedPr(merge, deps);
  };
}

async function handleMergedPr(
  merge: SpecMerge,
  deps: FloorSpecTicketsDeps,
): Promise<void> {
  const { summary, skip } = await startSpecTicketRunsWithSkip(
    merge,
    await deps.tickets(merge.repo),
  );

  if (skip) {
    await reportSkip(merge, skip, deps.recordSkip);

    return;
  }

  console.log(
    `[${SPEC_TICKETS_LINE}] ${merge.repo}#${merge.prNumber}: ${summary}`,
  );
}

async function reportSkip(
  { repo, prNumber }: SpecMerge,
  skip: SpecTicketsSkip,
  recordSkip: FloorSpecTicketsDeps["recordSkip"],
): Promise<void> {
  console.log(
    `[${SPEC_TICKETS_LINE}] spec tickets: ${repo}#${prNumber} not ticketed: ${describeSkip(skip)}`,
  );

  if (skip.reason !== "not_merged") {
    await recordSkip?.({ ...skip, repo, prNumber });
  }
}

const MERGED_CLOSE = z.object({
  repo: z.string(),
  pr_number: z.number(),
  merged: z.boolean(),
  base_ref: z.string(),
  merge_commit_sha: z.string(),
  branch: z.string(),
});

/** A close that names no merge commit, or no pull request, is not one to ticket; whether the close was a merge is the line starter's to decide. */
export function specMergeOf(params: Record<string, unknown>): SpecMerge | null {
  const close = MERGED_CLOSE.safeParse(params);

  return close.success
    ? {
        repo: close.data.repo,
        prNumber: close.data.pr_number,
        merged: close.data.merged,
        baseRef: close.data.base_ref,
        mergeCommitSha: close.data.merge_commit_sha,
        branch: close.data.branch,
      }
    : null;
}

export const floorSpecTicketsProductionDeps: FloorSpecTicketsDeps = {
  tickets: async (repo) => {
    const {
      pulls,
      repo: files,
      runs,
      settings: repoSettings,
    } = await projectFor(repo);

    return {
      floor: floorClient(),
      runs,
      loopOn: async () => specTicketsEnabled(await repoSettings.rawSettings()),
      defaultBranch: () => files.defaultBranch(),
      changedFiles: (_repo, prNumber) => changedFilesOf(pulls, prNumber),
      readSpec: (_repo, path, ref) => files.read(path, ref),
      openRuns: openSpecTicketRuns,
    };
  },
  recordSkip: async (skip) => {
    const { pulls } = await projectFor(skip.repo);
    const pr = await pulls.get(skip.prNumber).catch(() => null);

    await new PgSpecTicketsSkips(getPool()).record({
      repo: skip.repo,
      prNumber: skip.prNumber,
      prUrl: pr?.url ?? githubPullUrl(skip.repo, skip.prNumber),
      title: pr?.title ?? `#${skip.prNumber}`,
      reason: skip.reason,
      detail: describeSkip(skip),
    });
  },
};

async function changedFilesOf(
  pulls: { listFileChanges(number: number): Promise<PullFileChange[]> },
  prNumber: number,
): Promise<ChangedFile[]> {
  const changes = await pulls.listFileChanges(prNumber);

  return changes.map(({ filename, patch }) => ({ path: filename, patch }));
}

async function openSpecTicketRuns(name: string): Promise<OpenSpecTicketsRun[]> {
  const open = await (
    await runsOf(name)
  ).page({
    line: SPEC_TICKETS_LINE,
    open: true,
  });

  return openSpecTicketRunsOf(open.items);
}
