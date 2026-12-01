// Shared dependency-ordering check for blocked-reason and approve-merge (specs/protected-branch-merge).
import { loreTaskIdOf, type PipelineTask } from "@re-cinq/lore-shared";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

export interface DependencyPort {
  /** With `repo`, a task that targets another repository has no dependencies here. */
  getTaskDependsOn(
    taskId: string,
    pulls?: PullReader,
    repo?: string,
  ): Promise<string[]>;
  getTaskPr(taskId: string): Promise<number | null>;
  /** False when the two tasks target different repositories. */
  sameRepo?(taskId: string, otherId: string): Promise<boolean>;
}

export interface PullReader {
  get(
    prNumber: number,
  ): Promise<{ state: string; mergedAt?: string; createdAt?: string } | null>;
}

export interface TaskReader {
  getById(id: string): Promise<PipelineTask | null>;
  listByGroup(groupId: string): Promise<PipelineTask[]>;
}

export interface TaskPrLookup {
  prInfo(taskId: string): Promise<{ pr_number: number | null } | null>;
}

export interface TaskGroupRef {
  task_group_id: string;
  depends_on?: number[];
}

export interface DependencyProject extends Partial<DependencyPort> {
  taskGroup?(prNumber: number): Promise<TaskGroupRef | undefined>;
}

export async function resolveBlockingDependency(
  project: DependencyProject,
  pulls: PullReader,
  pr: Pick<PullRef, "number" | "body">,
): Promise<number | null> {
  const tgBlocker = await taskGroupBlocker(project, pulls, pr.number);

  return (
    tgBlocker ?? blockingDependencyPrOpt(project, pulls, pr.number, pr.body)
  );
}

async function taskGroupBlocker(
  project: DependencyProject,
  pulls: PullReader,
  prNumber: number,
): Promise<number | null> {
  const tg = await project.taskGroup?.(prNumber);
  const numbers = tg?.depends_on ?? [];
  const prs = await Promise.all(numbers.map((n) => pulls.get(n)));
  const index = prs.findIndex((p) => p != null && isUnmergedState(p));

  return numbers[index] ?? null;
}

type KeyCache = Map<string, Promise<string>>;

interface OrderingSources {
  tasks: TaskReader;
  queue: TaskPrLookup;
  pulls?: PullReader;
  keys: KeyCache;
}

interface TargetOrder {
  task: PipelineTask;
  ownKey: string | undefined;
  siblings: PipelineTask[];
  explicit: string[];
}

export function createDependencyPort(
  tasks: TaskReader,
  queue: TaskPrLookup,
): DependencyPort {
  const keysByPulls = new WeakMap<PullReader, KeyCache>();

  return {
    getTaskDependsOn: (taskId, pulls, repo) =>
      resolveTaskDependsOn(
        { tasks, queue, pulls, keys: keysFor(keysByPulls, pulls) },
        taskId,
        repo,
      ),
    getTaskPr: async (taskId) =>
      (await queue.prInfo(taskId))?.pr_number ?? null,
    sameRepo: (taskId, otherId) => sameTargetRepo(tasks, taskId, otherId),
  };
}

function keysFor(
  byPulls: WeakMap<PullReader, KeyCache>,
  pulls?: PullReader,
): KeyCache {
  const cached = pulls ? byPulls.get(pulls) : undefined;
  const keys = cached ?? new Map<string, Promise<string>>();

  if (pulls && !cached) {
    byPulls.set(pulls, keys);
  }

  return keys;
}

async function sameTargetRepo(
  tasks: TaskReader,
  taskId: string,
  otherId: string,
): Promise<boolean> {
  const [first, second] = await Promise.all([
    tasks.getById(taskId),
    tasks.getById(otherId),
  ]);

  return (
    first == null || second == null || first.target_repo === second.target_repo
  );
}

async function resolveTaskDependsOn(
  src: OrderingSources,
  taskId: string,
  repo?: string,
): Promise<string[]> {
  const task = await src.tasks.getById(taskId);

  if (!task || (repo !== undefined && task.target_repo !== repo)) {
    return [];
  }
  const refs = rawDependsOn(task);

  if (!task.task_group_id) {
    return refs;
  }
  const siblings = await src.tasks.listByGroup(task.task_group_id);
  const explicit = refs.map((ref) => matchSiblingId(siblings, ref) ?? ref);
  const older = await olderIndependentSiblings(src, task, siblings, explicit);

  return [...explicit, ...older];
}

async function olderIndependentSiblings(
  src: OrderingSources,
  task: PipelineTask,
  siblings: PipelineTask[],
  explicit: string[],
): Promise<string[]> {
  if (!task.created_at) {
    return [];
  }
  const keyed = await Promise.all(
    siblings.map(async (sib) => ({ sib, key: await orderingKey(src, sib) })),
  );
  const ownKey = keyed.find((row) => row.sib.id === task.id)?.key;
  const target: TargetOrder = { task, ownKey, siblings, explicit };

  return keyed
    .filter(({ sib, key }) => isOlderIndependent(sib, key, target))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ sib }) => sib.id);
}

/** PR creation time when the task has a PR with one, else the task's own. */
function orderingKey(
  src: OrderingSources,
  task: PipelineTask,
): Promise<string> {
  const pending = src.keys.get(task.id) ?? readOrderingKey(src, task);

  src.keys.set(task.id, pending);

  return pending;
}

async function readOrderingKey(
  src: OrderingSources,
  task: PipelineTask,
): Promise<string> {
  const prNumber = (await src.queue.prInfo(task.id))?.pr_number;
  const pr =
    prNumber != null && src.pulls ? await src.pulls.get(prNumber) : null;

  return pr?.createdAt ?? task.created_at;
}

function isOlderIndependent(
  sib: PipelineTask,
  key: string,
  { task, ownKey, siblings, explicit }: TargetOrder,
): boolean {
  const older =
    ownKey !== undefined && key < ownKey && isSameRepoPeer(sib, task);

  if (!older || explicit.includes(sib.id)) {
    return false;
  }

  return !siblingDependsOn(sib, task, siblings);
}

function isSameRepoPeer(sib: PipelineTask, task: PipelineTask): boolean {
  return sib.id !== task.id && sib.target_repo === task.target_repo;
}

function siblingDependsOn(
  sib: PipelineTask,
  target: PipelineTask,
  siblings: PipelineTask[],
): boolean {
  const resolved = rawDependsOn(sib).map(
    (ref) => matchSiblingId(siblings, ref) ?? ref,
  );

  return resolved.includes(target.id);
}

function rawDependsOn(task: PipelineTask): string[] {
  const raw = task.context_bundle?.depends_on;

  return Array.isArray(raw)
    ? raw.filter((ref): ref is string => typeof ref === "string")
    : [];
}

function matchSiblingId(
  siblings: PipelineTask[],
  ref: string,
): string | undefined {
  return siblings.find(
    (row) => row.id === ref || row.context_bundle?.spec_task_id === ref,
  )?.id;
}

interface BlockerLookup {
  port: Pick<DependencyPort, "getTaskPr" | "sameRepo">;
  pulls: PullReader;
  prNumber: number;
  taskId: string;
}

export async function blockingDependencyPrOpt(
  port: Partial<DependencyPort>,
  pulls: PullReader,
  prNumber: number,
  body: string | null | undefined,
): Promise<number | null> {
  const taskId = loreTaskIdOf(body);

  if (!taskId || !resolvesBlockers(port)) {
    return null;
  }
  const depIds = await port.getTaskDependsOn(taskId, pulls);

  return findFirstBlocker(depIds, { port, pulls, prNumber, taskId });
}

function resolvesBlockers(
  port: Partial<DependencyPort>,
): port is Pick<DependencyPort, "getTaskDependsOn" | "getTaskPr" | "sameRepo"> {
  return Boolean(port.getTaskDependsOn && port.getTaskPr);
}

async function findFirstBlocker(
  depTaskIds: string[],
  ctx: BlockerLookup,
): Promise<number | null> {
  for (const depTaskId of depTaskIds) {
    const blocker = await blockerPrFor(depTaskId, ctx);

    if (blocker !== null) {
      return blocker;
    }
  }

  return null;
}

async function blockerPrFor(
  depTaskId: string,
  ctx: BlockerLookup,
): Promise<number | null> {
  const depPr = await ctx.port.getTaskPr(depTaskId);

  if (depPr == null) {
    return null;
  }

  // Cross-repo PR numbers cannot be read via this repo's pulls; fail closed.
  if ((await ctx.port.sameRepo?.(ctx.taskId, depTaskId)) === false) {
    return depPr;
  }

  return (await isUnmergedDep(ctx.pulls, ctx.prNumber, depPr)) ? depPr : null;
}

async function isUnmergedDep(
  pulls: PullReader,
  prNumber: number,
  depPrNumber: number,
): Promise<boolean> {
  if (depPrNumber === prNumber) {
    return false;
  }

  const depPr = await pulls.get(depPrNumber);

  return depPr != null && isUnmergedState(depPr);
}

function isUnmergedState(depPr: { state: string; mergedAt?: string }): boolean {
  return depPr.state === "open" || !depPr.mergedAt;
}

export async function dependentOpenPulls<T extends PullRef>(
  deps: Partial<DependencyPort> & { pulls?: PullReader },
  openPulls: readonly T[],
  closedPulls: readonly (Pick<PullRef, "number" | "body"> | null)[],
  pulls: PullReader | undefined = deps.pulls,
): Promise<T[]> {
  const lookup = deps.getTaskDependsOn?.bind(deps);
  const closedTaskIds = closedIdsOf(closedPulls);

  if (!lookup || closedTaskIds.size === 0) {
    return [];
  }

  return filterDependents(openPulls, closedTaskIds, (taskId) =>
    lookup(taskId, pulls),
  );
}

function closedIdsOf(
  closedPulls: readonly (Pick<PullRef, "number" | "body"> | null)[],
): Set<string> {
  return new Set(closedPulls.flatMap((pr) => loreTaskIdOf(pr?.body) ?? []));
}

async function filterDependents<T extends PullRef>(
  openPulls: readonly T[],
  closedTaskIds: Set<string>,
  getTaskDependsOn: (taskId: string) => Promise<string[]>,
): Promise<T[]> {
  const matched: T[] = [];

  for (const pr of openPulls) {
    if (await dependsOnAnyTask(pr, closedTaskIds, getTaskDependsOn)) {
      matched.push(pr);
    }
  }

  return matched;
}

async function dependsOnAnyTask(
  pr: PullRef,
  closedTaskIds: Set<string>,
  getTaskDependsOn: (taskId: string) => Promise<string[]>,
): Promise<boolean> {
  const taskId = loreTaskIdOf(pr.body);
  const depIds = taskId ? await getTaskDependsOn(taskId) : [];

  return depIds.some((id) => closedTaskIds.has(id));
}
