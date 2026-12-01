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
}

export interface PullReader {
  get(
    prNumber: number,
  ): Promise<{ state: string; mergedAt?: string; createdAt?: string } | null>;
}

export interface TaskReader {
  getById(id: string): Promise<PipelineTask | null>;
  list(
    status?: string,
    limit?: number,
  ): Promise<{ tasks: Pick<PipelineTask, "id">[] }>;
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

async function resolveTaskDependsOn(
  src: OrderingSources,
  taskId: string,
  repo?: string,
): Promise<string[]> {
  const task = await src.tasks.getById(taskId);

  if (!task || (repo !== undefined && task.target_repo !== repo)) {
    return [];
  }
  const explicit = await mapGroupDependencies(
    src.tasks,
    task.task_group_id,
    rawDependsOn(task),
  );
  const older = await olderIndependentSiblings(src, task, explicit);

  return [...explicit, ...older];
}

function rawDependsOn(task: PipelineTask | null): string[] {
  const raw = task?.context_bundle?.depends_on;

  return Array.isArray(raw)
    ? raw.filter((ref): ref is string => typeof ref === "string")
    : [];
}

async function mapGroupDependencies(
  tasks: TaskReader,
  groupId: string | null | undefined,
  refs: string[],
): Promise<string[]> {
  if (!groupId || refs.length === 0) {
    return refs;
  }

  const siblings = await groupSiblings(tasks, groupId);

  return refs.map((ref) => matchSiblingId(siblings, ref) ?? ref);
}

interface OrderingSources {
  tasks: TaskReader;
  queue: TaskPrLookup;
  pulls?: PullReader;
  keys: KeyCache;
}

interface KeyedSibling {
  sib: PipelineTask;
  key: string;
}

interface TargetOrder {
  task: PipelineTask;
  ownKey: string | undefined;
  siblings: PipelineTask[];
  explicit: string[];
}

async function olderIndependentSiblings(
  src: OrderingSources,
  task: PipelineTask,
  explicit: string[],
): Promise<string[]> {
  if (!task.task_group_id || !task.created_at) {
    return [];
  }
  const siblings = await groupSiblings(src.tasks, task.task_group_id);
  const keyed = await Promise.all(
    siblings.map(async (sib) => ({ sib, key: await orderingKey(src, sib) })),
  );
  const ownKey = keyed.find((row) => row.sib.id === task.id)?.key;
  const target = { task, ownKey, siblings, explicit };

  return keyed
    .filter((entry) => isOlderIndependent(entry, target))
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
  { sib, key }: KeyedSibling,
  { task, ownKey, siblings, explicit }: TargetOrder,
): boolean {
  const older = ownKey !== undefined && sib.id !== task.id && key < ownKey;

  if (!older || explicit.includes(sib.id)) {
    return false;
  }

  return !siblingDependsOn(sib, task, siblings);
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

async function groupSiblings(
  tasks: TaskReader,
  groupId: string,
): Promise<PipelineTask[]> {
  const { tasks: listed } = await tasks.list(undefined, 200);
  const full = await Promise.all(listed.map((row) => tasks.getById(row.id)));

  return full.filter(
    (row): row is PipelineTask => row != null && row.task_group_id === groupId,
  );
}

function matchSiblingId(
  siblings: PipelineTask[],
  ref: string,
): string | undefined {
  return siblings.find(
    (row) => row.id === ref || row.context_bundle?.spec_task_id === ref,
  )?.id;
}

export async function blockingDependencyPrOpt(
  port: Partial<DependencyPort>,
  pulls: PullReader,
  prNumber: number,
  body: string | null | undefined,
): Promise<number | null> {
  const taskId = loreTaskIdOf(body);
  const getTaskPr = port.getTaskPr?.bind(port);

  if (!taskId || !port.getTaskDependsOn || !getTaskPr) {
    return null;
  }
  const depIds = await port.getTaskDependsOn(taskId, pulls);

  return findFirstBlocker(pulls, prNumber, depIds, getTaskPr);
}

async function findFirstBlocker(
  pulls: PullReader,
  prNumber: number,
  depTaskIds: string[],
  getTaskPr: (id: string) => Promise<number | null>,
): Promise<number | null> {
  for (const depTaskId of depTaskIds) {
    const depPrNumber = await getTaskPr(depTaskId);

    if (await isUnmergedDep(pulls, prNumber, depPrNumber)) {
      return depPrNumber;
    }
  }

  return null;
}

async function isUnmergedDep(
  pulls: PullReader,
  prNumber: number,
  depPrNumber: number | null,
): Promise<boolean> {
  if (depPrNumber == null || depPrNumber === prNumber) {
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
  const { getTaskDependsOn } = deps;

  if (!getTaskDependsOn) {
    return [];
  }

  const closedTaskIds = closedIdsOf(closedPulls);
  const lookup = getTaskDependsOn.bind(deps);

  return closedTaskIds.size > 0
    ? filterDependents(openPulls, closedTaskIds, (taskId) =>
        lookup(taskId, pulls),
      )
    : [];
}

function closedIdsOf(
  closedPulls: readonly (Pick<PullRef, "number" | "body"> | null)[],
): Set<string> {
  const ids = closedPulls
    .map((pr) => loreTaskIdOf(pr?.body))
    .filter((id): id is string => id !== null);

  return new Set(ids);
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

  if (!taskId) {
    return false;
  }

  const depIds = await getTaskDependsOn(taskId);

  return depIds.some((id) => closedTaskIds.has(id));
}
