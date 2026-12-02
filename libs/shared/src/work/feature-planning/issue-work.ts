// What the `issues` station files, decided from the decomposition alone. Pure: the station does the IO, this decides.

import {
  DEFAULT_PRIORITY,
  LORE_BLOCKED_LABEL,
  PRIORITY_LABELS,
} from "../../domain/backlog/labels.js";
import type {
  DecompTask,
  DecompositionResult,
  UserStory,
} from "../../domain/feature-planning/decomposition-result.js";

/** Every Lore-filed issue carries this, so a repo can find or ignore them all. */
export const BASE_STORY_LABELS = ["lore-managed", "user-story"] as const;

/** Every task issue carries this, so a repo can find or ignore them all. */
export const BASE_TASK_LABELS = ["lore-managed"] as const;

/** What a triage child issue carries instead of a priority: nothing queues it until a person picks one (specs/issue-triage). */
export const TRIAGE_TASK_LABEL = "triage: needs-priority";

export interface IssueWorkOptions {
  /** The story issue's title; without one it is named after the first slice. */
  planTitle?: string;
  /** False files the task issues for a person to queue: no priority label, the triage label instead. */
  queue?: boolean;
}

/** The ONE issue a plan becomes; its decomposed slices are sections inside it. */
export interface PlannedStory {
  title: string;
  labels: string[];
}

export interface PlannedTask {
  /** The task issue's title: its id, then its own title or its description. */
  title: string;
  description: string;
  labels: string[];
  /** Which slice (story section) this task belongs to. */
  storyIndex: number;
  task: UserStory["tasks"][number];
}

export type IssueWork =
  | { outcome: "proceed"; story: PlannedStory; tasks: PlannedTask[] }
  | { outcome: "changes_requested"; objection: string };

/** The story issue and task issues a decomposition calls for, or the objection that sends it back; rejects invented labels because GitHub's create-issue silently adds unknown ones to the repo's real taxonomy. */
export function decideIssueWork(
  decomposition: DecompositionResult,
  repoLabels: readonly string[],
  { planTitle, queue = true }: IssueWorkOptions = {},
): IssueWork {
  const objection = firstObjection(decomposition, repoLabels);

  if (objection) {
    return { outcome: "changes_requested", objection };
  }
  const { stories } = decomposition;

  return {
    outcome: "proceed",
    story: plannedStory(stories, planTitle),
    tasks: plannedTasks(stories, queue ? taskLabels : unqueuedLabels),
  };
}

/** Why this decomposition cannot be filed, if it cannot. Each objection is written to be ACTED ON by the model that produced it — this text goes back as the rework prompt, so "no user stories" and a list of the exact unknown labels are instructions, not diagnostics. Labels are checked against the repo because inventing one silently files an Issue nobody's filters will ever show. */
function firstObjection(
  decomposition: DecompositionResult,
  repoLabels: readonly string[],
): string | null {
  if (decomposition.stories.length === 0) {
    return "the decomposition contains no user stories";
  }
  const { stories } = decomposition;
  const taskless = stories.find((s) => s.tasks.length === 0);

  if (taskless) {
    return `the story "${taskless.title}" breaks into no tasks — a story nobody can start is not an implementation plan`;
  }

  return (
    confirmationOnlyObjection(stories) ??
    unknownLabelObjection(stories, repoLabels)
  );
}

/** The objection naming the first task whose every acceptance criterion is a person confirming, or null when none is. */
function confirmationOnlyObjection(
  stories: DecompositionResult["stories"],
): string | null {
  const task = stories
    .flatMap((story) => story.tasks)
    .find((candidate) => isConfirmationOnly(candidate.acceptance_criteria));

  if (!task) {
    return null;
  }
  const quoted = (task.acceptance_criteria ?? [])
    .filter((criterion) => criterion.trim() !== "")
    .join("; ");

  return `task ${task.id} "${task.title ?? task.description}" has no acceptance but a person confirming ("${quoted}"): give it an outcome the loop can show done, decide it from the code, or list it under not_ticketed`;
}

const PERSON_CONFIRMING =
  /\b(product owner|owner|team|stakeholders?|reviewers?|someone|somebody|a person|people|a human|humans|managers?|leads?|designers?|engineers?|customers?|the client|po)\b\s+(?:(?:has|have)\s+)?(?:\w+ly\s+)?(confirms?|confirmed|agrees?|agreed|signs? off|signed off|approves?|approved)\b/i;

/** True when there is acceptance and every non-blank criterion is a person confirming. */
function isConfirmationOnly(criteria: readonly string[] | undefined): boolean {
  const present =
    criteria?.filter((criterion) => criterion.trim() !== "") ?? [];

  return (
    present.length > 0 &&
    present.every((criterion) =>
      clausesOf(criterion).every((clause) => PERSON_CONFIRMING.test(clause)),
    )
  );
}

/** The clauses of a criterion, split on semicolons and the words and, but, also. */
function clausesOf(criterion: string): string[] {
  return criterion
    .replace(
      /\breviewed\s+and\s+(?=(?:approved|confirmed|agreed|signed\s+off)\b)/gi,
      "",
    )
    .split(/;|\b(?:and|but|also)\b/i)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/** The objection naming every label the decomposition invented, or null when all of them already exist in the repo. */
function unknownLabelObjection(
  stories: DecompositionResult["stories"],
  repoLabels: readonly string[],
): string | null {
  const known = new Set(repoLabels);
  const unknown = new Set(
    stories
      .flatMap((story) => proposedLabels(story))
      .filter((label) => !known.has(label)),
  );

  if (unknown.size === 0) {
    return null;
  }
  const named = [...unknown]
    .sort()
    .map((l) => `"${l}"`)
    .join(", ");

  return `these labels do not exist in this repository: ${named}. Use only labels the repo already has.`;
}

/** Every label the decomposition proposes for a story and its tasks. */
function proposedLabels(story: UserStory): string[] {
  return [
    ...(story.labels ?? []),
    ...story.tasks.flatMap((t) => t.labels ?? []),
  ];
}

function plannedStory(
  stories: DecompositionResult["stories"],
  planTitle: string | undefined,
): PlannedStory {
  return {
    title: `User story: ${planTitle ?? stories[0].title}`,
    labels: distinct([
      ...stories.flatMap((story) => story.labels ?? []),
      ...BASE_STORY_LABELS,
    ]),
  };
}

function plannedTasks(
  stories: DecompositionResult["stories"],
  labelsOf: (task: DecompTask) => string[],
): PlannedTask[] {
  return stories.flatMap((story, storyIndex) =>
    story.tasks.map((task) => ({
      title: `${task.id}: ${task.title ?? task.description}`,
      description: task.description,
      labels: labelsOf(task),
      storyIndex,
      task,
    })),
  );
}

/** A task issue's labels: its own, Lore's, and the priority label that queues it for the implementation loop — added only when the decomposition chose none, because `orderBacklog` holds back a ticket carrying two — then `lore:blocked` on a task a person must do, so removing it is all that queues the ticket. */
function taskLabels({
  labels: chosen = [],
  needs_person,
}: DecompTask): string[] {
  const queued = PRIORITY_LABELS.some((p) => chosen.includes(p))
    ? []
    : [DEFAULT_PRIORITY];
  const parked = needs_person ? [LORE_BLOCKED_LABEL] : [];

  return distinct([...chosen, ...BASE_TASK_LABELS, ...queued, ...parked]);
}

function unqueuedLabels({
  labels: chosen = [],
  needs_person,
}: DecompTask): string[] {
  const unprioritized = chosen.filter(
    (label) => !(PRIORITY_LABELS as readonly string[]).includes(label),
  );

  const parked = needs_person ? [LORE_BLOCKED_LABEL] : [];

  return distinct([
    ...unprioritized,
    ...BASE_TASK_LABELS,
    TRIAGE_TASK_LABEL,
    ...parked,
  ]);
}

function distinct(labels: string[]): string[] {
  return [...new Set(labels)];
}
