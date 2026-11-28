import { enforceTrue } from "../../lib/enforce.js";
import { specFileOf } from "./issue-coverage.js";
import { z } from "zod";
import { implementationEvidenceSchema } from "./grounding.js";
import { leftOutField } from "./left-out-field.js";

const statementAssessmentSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  status: z.enum(["missing", "partial", "present"]).catch("missing"),
  evidence: z.array(implementationEvidenceSchema).catch([]),
  // Why a statement whose linked test exists is still missing (specs/spec-tickets FR23).
  reason: z.string().trim().min(1).optional().catch(undefined),
});

const inPlaceSchema = implementationEvidenceSchema.extend({
  file: z.string().min(1),
  line: z.number().int().positive(),
});

export type StatementAssessment = z.infer<typeof statementAssessmentSchema>;
export type InPlace = z.infer<typeof inPlaceSchema>;
// Feature spec decomposition into user stories/tasks (ADR-029); lenient parse, pure, no I/O.

export interface DecompTask {
  id: string; // "T001"
  description: string;
  depends_on: string[]; // ["T002"]
  parallelizable: boolean;
  phase: number; // 0 when the agent gives no phase
  file_path?: string;
  /** Agent labels from repo REAL list; validated (see decideIssueWork) to prevent GitHub silent invention. */
  labels?: string[];
  /** The task's own issue: a developer implements it from this plus the linked references, nothing else. */
  title?: string;
  context?: string;
  changes?: string;
  acceptance_criteria?: string[];
  test_plan?: string;
  references?: string[];
  /** The spec.md lines where the statements this task implements begin; its issue links each, and the issue-coverage check counts them. */
  spec_lines?: SpecLine[];
  /** The approved plan's passages the task comes from, quoted as written: the plan is not in the repository. */
  plan_quotes?: string[];
  /** What a person must do because the implementation loop cannot from a checkout of the repo; its issue is filed parked. */
  needs_person?: string;
  in_place?: InPlace[];
  remaining?: string;
}

/** A line of the spec the plan is chiefly about, or of `file` when the plan's spec PR wrote it in another spec. */
export interface SpecLine {
  file?: string;
  line: number;
}

export interface UserStory {
  title: string;
  summary: string;
  acceptance_criteria: string[];
  tasks: DecompTask[];
  /** Labels for this story's Issue, chosen from the repo's real label list. */
  labels?: string[];
}

/** A statement of the spec decompose did not ticket because it is about the document, not work. */
export interface NotTicketed {
  line: number;
  text: string;
  reason: string;
}

export interface DecompositionResult {
  /** The commit the spec was read at, so its line numbers mean what decompose saw. */
  spec_commit?: string;
  stories: UserStory[];
  statements?: StatementAssessment[];
  /** Spec statements about the document itself, which decompose leaves out of the tickets. */
  not_ticketed?: NotTicketed[];
}

/** Parse + normalize decomposition; throws on structural failure, tolerates field-name drift. */
export function parseDecomposition(raw: unknown): DecompositionResult {
  enforceTrue(
    !(!raw || typeof raw !== "object" || Array.isArray(raw)),
    Error,
    "decomposition: root must be an object",
  );
  const stories = (raw as Record<string, unknown>).stories;

  const message = "decomposition: stories must be an array";

  enforceTrue(Array.isArray(stories), Error, message);

  const specCommit = (raw as Record<string, unknown>).spec_commit;

  return {
    ...(typeof specCommit === "string" && specCommit
      ? { spec_commit: specCommit }
      : {}),
    stories: stories.map(normalizeStory),
    ...assessmentField((raw as Record<string, unknown>).statements),
    ...leftOutField((raw as Record<string, unknown>).not_ticketed),
  };
}

function normalizeStory(raw: unknown): UserStory {
  const title = requiredStoryTitle(raw);
  const s = raw as Record<string, unknown>;
  const tasksRaw = Array.isArray(s.tasks) ? s.tasks : [];

  const story: UserStory = {
    title,
    summary: typeof s.summary === "string" ? s.summary : "",
    acceptance_criteria: asStringList(
      s.acceptance_criteria ?? s.acceptanceCriteria,
    ),
    tasks: tasksRaw.map(normalizeTask),
  };

  applyStoryLabels(story, s);

  return story;
}

function requiredStoryTitle(raw: unknown): string {
  enforceTrue(
    !(!raw || typeof raw !== "object" || Array.isArray(raw)),
    Error,
    "decomposition: each story must be an object",
  );
  const title = storyTitle(raw as Record<string, unknown>);

  enforceTrue(title, Error, "decomposition: each story needs a title");

  return title;
}

function storyTitle(s: Record<string, unknown>): string | false {
  const titleField = typeof s.title === "string" && s.title;
  const nameField = typeof s.name === "string" && s.name;

  return titleField || nameField;
}

function normalizeTask(raw: unknown, index: number): DecompTask {
  const id = `T${String(index + 1).padStart(3, "0")}`;

  if (typeof raw === "string") {
    return normalizeTaskFromString(raw, id);
  }
  enforceTrue(
    !(!raw || typeof raw !== "object"),
    Error,
    "decomposition: task must be an object or string",
  );

  return normalizeTaskFromObject(raw as Record<string, unknown>, id);
}

function normalizeTaskFromString(raw: string, id: string): DecompTask {
  enforceTrue(raw.trim(), Error, "decomposition: task description is required");

  return {
    id,
    description: raw,
    depends_on: [],
    parallelizable: false,
    phase: 0,
  };
}

function normalizeTaskFromObject(
  t: Record<string, unknown>,
  id: string,
): DecompTask {
  const task: DecompTask = {
    id: taskId(t, id),
    description: requiredTaskDescription(t),
    depends_on: asStringList(t.depends_on ?? t.dependsOn),
    parallelizable: t.parallelizable === true,
    phase: taskPhase(t),
  };

  applyTaskOptionals(task, t);

  return task;
}

function taskId(t: Record<string, unknown>, fallback: string): string {
  return typeof t.id === "string" && t.id ? t.id : fallback;
}

function requiredTaskDescription(t: Record<string, unknown>): string {
  const description = taskDescription(t);

  enforceTrue(
    description,
    Error,
    "decomposition: task description is required",
  );

  return description;
}

function taskDescription(t: Record<string, unknown>): string | false {
  const descriptionField = typeof t.description === "string" && t.description;
  const textField = typeof t.text === "string" && t.text;

  return descriptionField || textField;
}

function taskPhase(t: Record<string, unknown>): number {
  return typeof t.phase === "number" ? t.phase : 0;
}

/** The fields a task may omit entirely — set only when present, because an explicit `undefined` reads back as a declared-but-empty field. */
function applyTaskOptionals(
  task: DecompTask,
  t: Record<string, unknown>,
): void {
  const filePath = taskFilePath(t);

  if (filePath) {
    task.file_path = filePath;
  }
  const labels = asStringList(t.labels);

  if (labels.length) {
    task.labels = labels;
  }
  const specLines = asLineList(t.spec_lines);

  if (specLines.length) {
    task.spec_lines = specLines;
  }
  Object.assign(task, taskIssueDetail(t));
}

/** The detail a task's issue carries, read leniently from anything shaped like a task (the decomposition, or a spec-task's context bundle); each field only when written. */
export type TaskIssueDetail = Pick<
  DecompTask,
  | "title"
  | "context"
  | "changes"
  | "acceptance_criteria"
  | "test_plan"
  | "references"
  | "plan_quotes"
  | "needs_person"
  | "in_place"
  | "remaining"
>;

export function taskIssueDetail(source: object): TaskIssueDetail {
  const t = source as Record<string, unknown>;

  return {
    ...textField("title", t.title),
    ...textField("context", t.context),
    ...textField("changes", t.changes),
    ...textField("test_plan", t.test_plan ?? t.testPlan),
    ...listField(
      "acceptance_criteria",
      t.acceptance_criteria ?? t.acceptanceCriteria,
    ),
    ...listField("references", t.references),
    ...listField("plan_quotes", t.plan_quotes),
    ...textField("needs_person", t.needs_person),
    ...implementationDetail(t),
  };
}

function implementationDetail(
  source: Record<string, unknown>,
): Pick<TaskIssueDetail, "remaining" | "in_place"> {
  const parsed = z.array(inPlaceSchema).safeParse(source.in_place);

  return {
    ...textField("remaining", source.remaining),
    ...(Array.isArray(source.in_place)
      ? { in_place: parsed.success ? parsed.data : [] }
      : {}),
  };
}

function assessmentField(
  value: unknown,
): Pick<DecompositionResult, "statements"> {
  return Array.isArray(value)
    ? { statements: normalizedAssessments(value) }
    : {};
}

function textField<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string>> {
  return typeof value === "string" && value.trim()
    ? ({ [key]: value } as Record<K, string>)
    : {};
}

function listField<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string[]>> {
  const list = asStringList(value);

  return list.length ? ({ [key]: list } as Record<K, string[]>) : {};
}

function taskFilePath(t: Record<string, unknown>): string | undefined {
  const filePath = t.file_path ?? t.filePath;

  return typeof filePath === "string" && filePath ? filePath : undefined;
}

function applyStoryLabels(story: UserStory, s: Record<string, unknown>): void {
  const labels = asStringList(s.labels);

  if (labels.length) {
    story.labels = labels;
  }
}

function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.filter((s): s is string => typeof s === "string" && s.length > 0);
  }

  if (typeof v === "string" && v.length > 0) {
    return [v];
  }

  return [];
}

// A bare list names lines of the main spec; an object keyed by spec path names lines of each spec the plan wrote.
function asLineList(v: unknown): SpecLine[] {
  if (Array.isArray(v)) {
    return v.flatMap(lineEntry);
  }
  const byFile = v && typeof v === "object" ? Object.entries(v) : [];

  return byFile.flatMap(([path, lines]) =>
    wholeLines(Array.isArray(lines) ? lines : []).map((line) => ({
      file: specFileOf(path),
      line,
    })),
  );
}

function lineEntry(entry: unknown): SpecLine[] {
  if (!entry || typeof entry !== "object") {
    return wholeLines([entry]).map((line) => ({ line }));
  }
  const parsed = z
    .object({ file: z.string().optional(), line: z.number().int().positive() })
    .safeParse(entry);

  return parsed.success ? [parsed.data] : [];
}

function wholeLines(values: unknown[]): number[] {
  return values
    .map(Number)
    .filter((line) => Number.isInteger(line) && line > 0);
}

function normalizedAssessments(value: unknown): StatementAssessment[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry: unknown) => {
    const parsed = statementAssessmentSchema.safeParse(entry);

    return parsed.success ? [parsed.data] : [];
  });
}
