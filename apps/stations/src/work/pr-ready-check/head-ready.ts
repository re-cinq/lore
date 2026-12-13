// Reads a loop pull request's head the way upkeep and the sweep do and judges it (specs/implementation-loop FR17).
import type { Project } from "@re-cinq/lore-shared";
import {
  ciConclusionOf,
  ciJudgedSha,
  externalCheckRuns,
  loreReviewVerdict,
} from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import { headReady, type HeadFacts } from "../../outbound/loop-head-checks.js";
import { projectFor } from "../../outbound/project-boot.js";
import { productionPrReads } from "./pr-ready-check.js";
import { sweepRepoCache } from "./sweep-reads.js";

/** One round of head judgements' reads: the repository's facts (its default branch's CI) and each pull request's are asked once however many heads the round judges. */
export interface HeadReadReads {
  projectOf(repo: string): Promise<Project>;
  hasCiHistory(repo: string): Promise<boolean>;
  pulls: ReturnType<typeof productionPrReads>;
}

/** The reads one round of head judgements shares, such as one tick's judgement of every open run of a repository. */
export function headReadReads(
  projectOfRepo: (repo: string) => Promise<Project> = projectFor,
): HeadReadReads {
  const { projectOf, hasCiHistory } = sweepRepoCache(projectOfRepo);

  return { projectOf, hasCiHistory, pulls: productionPrReads(projectOf) };
}

/** Whether the pull request's head is ready to merge. CI and Lore's review are read from the commit CI judged, so a `[skip ci]` commit on top does not hide them; a person's thread or body review the loop has not handled keeps it from reading ready. */
export async function headReadyOf(
  repo: string,
  prNumber: number,
  reads: HeadReadReads = headReadReads(),
): Promise<boolean> {
  const judged = ciJudgedSha(await reads.pulls.listPrCommits(repo, prNumber));
  const [checks, hasCiHistory, peopleWaiting] = await Promise.all([
    judged ? reads.pulls.listChecks(repo, judged) : [],
    reads.hasCiHistory(repo),
    peopleWaitingOn(reads.pulls, repo, prNumber),
  ]);
  const facts: HeadFacts = {
    ci: judged ? ciConclusionOf(externalCheckRuns(checks)) : "none",
    hasCiHistory,
    review: loreReviewVerdict(checks),
    peopleWaiting,
  };

  return headReady(facts);
}

async function peopleWaitingOn(
  pulls: HeadReadReads["pulls"],
  repo: string,
  prNumber: number,
): Promise<number> {
  const [threads, reviews] = await Promise.all([
    pulls.prPeopleThreads?.(repo, prNumber) ?? [],
    pulls.prPeopleReviews?.(repo, prNumber) ?? [],
  ]);

  return threads.length + reviews.length;
}
