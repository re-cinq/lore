// The `pr_merged` audit row the KPI view counts (specs/protected-branch-merge SC-002, SC-004).

import { loreTaskIdOf } from "@re-cinq/lore-shared";
import { codeownersOf, ownedPaths } from "@re-cinq/lore-shared/codeowners.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { PullReader } from "../outbound/task-ordering.js";
import { approvers } from "./derivation.js";
import type { BlockedReasonProject } from "./station.js";

const TASK_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Writes the merge's row once; a redelivered close finds it written and writes no second one. */
export async function auditMerge(
  project: BlockedReasonProject,
  login: string,
  number: number,
): Promise<string> {
  const pr = await project.pulls.get(number);

  if (pr?.author !== login) {
    return `#${number} not Lore's`;
  }

  if (await project.audit.recorded("pr_merged", { prNumber: number })) {
    return `#${number} merge already audited`;
  }
  await writeMerge(project, pr);

  return `#${number} merge audited`;
}

async function writeMerge(
  project: BlockedReasonProject,
  pr: PullRef,
): Promise<void> {
  const taskId = loreTaskIdOf(pr.body);
  const evidence = await mergeEvidence(project, pr, taskId);
  const payload = {
    prNumber: pr.number,
    mergedAt: pr.mergedAt ?? null,
    taskId,
    ...evidence,
  };

  await project.audit.write({
    event_type: "pr_merged",
    task_id: taskId,
    payload,
  });
}

/** What the KPI view judges a merge by: the tasks it had to wait for, the CODEOWNERS paths it touched and who approved it. */
async function mergeEvidence(
  project: BlockedReasonProject,
  pr: PullRef,
  taskId: string | null,
) {
  const { pulls, repo } = project;
  const [files, reviews, codeowners, dependsOn] = await Promise.all([
    pulls.listFiles(pr.number),
    pulls.listReviews(pr.number),
    codeownersOf(repo),
    dependencyTaskIds(project, pr, taskId),
  ]);

  return {
    dependsOn,
    sensitivePaths: ownedPaths(files, codeowners),
    approvedBy: approvers(reviews),
  };
}

/** A PR with no Lore-Task, or a project with no dependency lookup, depends on no task. */
async function dependencyTaskIds(
  { pulls, getTaskDependsOn }: BlockedReasonProject,
  pr: PullRef,
  taskId: string | null,
): Promise<string[]> {
  if (!taskId || !getTaskDependsOn) {
    return [];
  }
  const refs = await getTaskDependsOn(taskId, pulls as PullReader, pr.repo);

  return refs.filter((ref) => TASK_UUID.test(ref));
}
