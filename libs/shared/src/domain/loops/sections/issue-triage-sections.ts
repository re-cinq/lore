// Issue triage in the sections every loop answers (specs/issue-triage FR28): the open issues carrying a triage label, and the open triage runs on them.
import {
  readTogether,
  type LoopRowFields,
  type LoopSections,
  type PipelineNode,
} from "../loop-sections.js";

export const TRIAGE_LINE = "issue-triage";

const TRIAGE_PREFIX = "triage: ";

export interface TriageRow extends LoopRowFields {
  issue_number: number;
  issue_url: string | null;
}

/** Issue triage in the shared loop sections: Current, a triage run is working it; Backlog, `triage: needs-triage`; Parked, triage stopped on something a person must answer, a run waiting at its human gate among them; Awaiting merge, always empty (triage has no pull request to merge); Recently addressed, `triage: needs-priority`, triage done and the issue waiting for a priority label. A row's `state` is the issue's triage label without its `triage: ` prefix, or `triaging` for an issue a run took up before it was labelled. */
export type IssueTriage = LoopSections<TriageRow>;

export interface TriageIssue {
  number: number;
  title: string;
  state?: string;
  url?: string;
  labels?: string[];
  createdAt?: string;
}

/** An open issue-triage run, by the issue it was started for. */
export interface TriageRun {
  id: string;
  issueNumber: string | undefined;
  pipeline: PipelineNode[];
}

/** The repository's issues, as triage reads them. */
export interface TriageIssueReads {
  list(filter: { state: "open"; labels: string[] }): Promise<TriageIssue[]>;
  get(number: number): Promise<TriageIssue | null>;
}

export interface TriageReads {
  /** The repository's open triage runs, each by the issue it was started for. */
  openRuns(): Promise<readonly TriageRun[]>;
  issues: TriageIssueReads;
}

/** Triage's issues and its open runs, read together, then the issues a run took up before any label landed. */
export async function readIssueTriage(
  reads: TriageReads,
): Promise<IssueTriage> {
  const [labelled, runs] = await readTogether(
    () => triageLabelled(reads.issues),
    () => reads.openRuns(),
  );

  return triageBuckets(await withRunIssues(reads.issues, labelled, runs), runs);
}

/** The open issues carrying any `triage:` label, one GitHub list per label read together and joined, an issue with several once: triage's issues and not every open one (re-cinq/lore has 555). Every label the board reads a state from is asked, because a child issue triage filed carries `triage: needs-priority` alone (specs/issue-triage FR33), so no one label covers them all. */
async function triageLabelled(
  issues: TriageIssueReads,
): Promise<TriageIssue[]> {
  const lists = await Promise.all(
    TRIAGE_PRECEDENCE.map((state) =>
      issues.list({ state: "open", labels: [`${TRIAGE_PREFIX}${state}`] }),
    ),
  );

  return [
    ...new Map(lists.flat().map((issue) => [issue.number, issue])).values(),
  ];
}

/** The issues a triage run took up before any label landed: not in the labelled list, read one by one and once however many runs took one up, a handful at most. */
async function withRunIssues(
  issues: TriageIssueReads,
  labelled: readonly TriageIssue[],
  runs: readonly TriageRun[],
): Promise<TriageIssue[]> {
  const listed = new Set(labelled.map((issue) => String(issue.number)));
  const unlisted = new Set(
    runs
      .map((run) => run.issueNumber)
      .filter((n): n is string => n !== undefined && !listed.has(n)),
  );
  const read = await Promise.all(
    [...unlisted].map((n) => issues.get(Number(n))),
  );

  return [
    ...labelled,
    ...read.filter((issue): issue is TriageIssue => issue?.state === "open"),
  ];
}

export function triageBuckets(
  issues: readonly TriageIssue[],
  openRuns: readonly TriageRun[],
): IssueTriage {
  const rows = issues
    .map((issue) => triageRow(issue, openRuns))
    .filter((row): row is TriageRow => row !== null);
  const idle = rows.filter((row) => row.pipeline === null);
  const working = rows.filter(
    (row): row is WorkingRow => row.pipeline !== null,
  );

  return {
    current: working.filter((row) => !atHumanGate(row)),
    backlog: idle.filter((row) => row.state === "needs-triage"),
    parked: parkedRows(working, idle),
    awaiting_merge: [],
    recent: idle.filter((row) => row.state === "needs-priority"),
  };
}

/** Triage stopped on a person: a run waiting at its human gate, or an idle issue neither still to do nor done. */
function parkedRows(
  working: readonly WorkingRow[],
  idle: readonly TriageRow[],
): TriageRow[] {
  return [
    ...working.filter(atHumanGate),
    ...idle.filter((row) => !SETTLED_ELSEWHERE.has(row.state)),
  ];
}

/** A row an open run is on: its stages are that run's. */
type WorkingRow = TriageRow & { pipeline: PipelineNode[] };

/** A run waiting at its human gate is a person's to answer (a `lore:implementation` label queues the issue), not the loop's to work. */
function atHumanGate(row: WorkingRow): boolean {
  return row.pipeline.some(
    (node) => node.node_id === "human-gate" && node.state === "waiting",
  );
}

/** The idle states that are not parked: still to do, or done. */
const SETTLED_ELSEWHERE = new Set(["needs-triage", "needs-priority"]);

/** An issue is triage's when it carries a triage label or a triage run is open on it. */
function triageRow(
  issue: TriageIssue,
  openRuns: readonly TriageRun[],
): TriageRow | null {
  const state = triageState(issue.labels ?? []);
  const run = openRuns.find((r) => r.issueNumber === String(issue.number));

  if (!state && !run) {
    return null;
  }

  return {
    ...issueFields(issue),
    state: state ?? "triaging",
    ...runFields(run),
  };
}

function runFields(
  run: TriageRun | undefined,
): Pick<TriageRow, "run_id" | "pipeline"> {
  return run
    ? { run_id: run.id, pipeline: run.pipeline }
    : { run_id: null, pipeline: null };
}

/** The triage line only ever adds labels, so an issue keeps `needs-triage` beside every later one: the most progressed label is its state. */
const TRIAGE_PRECEDENCE = [
  "failed",
  "needs-priority",
  "not-actionable",
  "unable-to-reproduce",
  "needs-reproduction",
  "skipped",
  "diagnosed",
  "reproduced",
  "needs-triage",
];

/** The issue's most progressed triage label without its prefix, absent when it carries none. */
function triageState(labels: readonly string[]): string | undefined {
  const states = labels
    .filter((l) => l.startsWith(TRIAGE_PREFIX))
    .map((l) => l.slice(TRIAGE_PREFIX.length));

  return TRIAGE_PRECEDENCE.find((s) => states.includes(s)) ?? states[0];
}

function issueFields(issue: TriageIssue) {
  return {
    issue_number: issue.number,
    issue_url: issue.url ?? null,
    title: issue.title,
    created_at: issue.createdAt ?? null,
  };
}
