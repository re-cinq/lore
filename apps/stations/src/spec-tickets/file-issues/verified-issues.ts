import { eventLine } from "@re-cinq/lore-sdk/station";
import { type NodeResult } from "@re-cinq/lore-assembly-lines";
import {
  parseDecomposition,
  type DecompositionResult,
} from "@re-cinq/lore-shared/feature-planning/decomposition-result.js";
import { parseModelJson } from "@re-cinq/lore-shared/feature-planning/model-json.js";
import { decideIssueWork } from "@re-cinq/lore-shared/feature-planning/issue-work.js";
import {
  actionableDecomposition,
  completedTasks,
  presentStatements,
} from "@re-cinq/lore-shared/spec-tickets/implementation-tasks.js";
import {
  issueCoverage,
  issueCoverageBrief,
  ticketableSpecs,
} from "@re-cinq/lore-shared/feature-planning/issue-coverage.js";
import type { StationInput } from "@re-cinq/lore-shared/station-input.js";
import { withoutDriftIn } from "@re-cinq/lore-shared/spec-tickets/grounded-statements.js";
import type { DecomposedSpecs } from "../../planning/file-issues/decomposed-spec.js";
import { filingContext, specOfRun } from "../../planning/file-issues/issues.js";
import {
  filePlanIssues,
  type FilingContext,
  type StationProject,
  type ProceedWork,
} from "../../planning/file-issues/plan-issue-filing.js";

export async function runVerifiedIssuesStation(
  input: StationInput,
  project: StationProject,
): Promise<NodeResult> {
  const { actionable, context } = await prepareFiling(input, project);
  const planTitle = input.params.plan_title;
  const work = context.nothingRemaining
    ? emptyWork(planTitle)
    : decideIssueWork(actionable, await project.issues.listLabels(), {
        planTitle,
      });

  if (work.outcome === "changes_requested") {
    return {
      outcome: "changes_requested",
      extras: { "Lore-Issues-Objection": work.objection },
    };
  }
  const number = await filePlanIssues(project, work, context);

  return filingResult(number, work, context);
}

async function prepareFiling(input: StationInput, project: StationProject) {
  const original = parseDecomposition(
    parseModelJson(input.params.feature_decomposition),
  );
  const { actionable, spec } = await groundedFiling(project, input, original);
  const context = filingContext(input, actionable, { uiUrl: undefined, spec });

  return {
    actionable,
    context: {
      ...context,
      ...completionContext(input, original),
      ...coverageContext(context, {
        filed: actionable,
        counted: countedDecomposition(input) ?? actionable,
        original,
      }),
    },
  };
}

/** The actionable tasks and the spec, less every statement naming code this repository does not hold, which is logged as drift. */
async function groundedFiling(
  project: StationProject,
  input: StationInput,
  original: DecompositionResult,
): Promise<{
  actionable: DecompositionResult;
  spec: DecomposedSpecs | undefined;
}> {
  const actionable = actionableDecomposition(original, input.params.spec_path);
  const spec = await specOfRun(project, input, original);

  if (!spec) {
    return { actionable, spec };
  }
  const tree = await project.repo.tree(original.spec_commit ?? input.branch);
  const grounded = withoutDriftIn(spec, actionable, tree, logEvent);

  return { actionable: grounded.decomposition, spec: grounded.spec };
}

/** The decomposition before the dedupe step dropped the tasks other tickets hold, when the line hands it over. */
function countedDecomposition(
  input: StationInput,
): DecompositionResult | undefined {
  const { counted_decomposition: counted, spec_path: specPath } = input.params;

  return counted
    ? actionableDecomposition(
        parseDecomposition(parseModelJson(counted)),
        specPath,
      )
    : undefined;
}

interface CoverageSources {
  /** The tasks that become issues. */
  filed: DecompositionResult;
  /** The tasks whose statements count as covered. */
  counted: DecompositionResult;
  original: DecompositionResult;
}

function completionContext(input: StationInput, original: DecompositionResult) {
  const completed = completedTasks(original, input.params.spec_path);

  return {
    completed,
    completedIds: new Set(completed.map((task) => task.id)),
    commit: original.spec_commit,
    statements: original.statements,
  };
}

function coverageContext(
  context: FilingContext,
  { filed, counted, original }: CoverageSources,
) {
  const { spec } = context;
  const covered = spec ? coveredIn(spec, counted, original) : undefined;
  const coverage =
    covered && spec
      ? issueCoverageBrief(covered, spec.linkOf, {
          implementationVerified: true,
        })
      : undefined;

  return {
    nothingRemaining:
      tasksOf(filed).length === 0 && covered?.missing.length === 0,
    story: { ...context.story, coverage },
  };
}

/** A statement decompose listed as not ticketed is no task's to name, so the story lists it under "Not ticketed" only. */
function coveredIn(
  spec: DecomposedSpecs,
  counted: DecompositionResult,
  original: DecompositionResult,
) {
  return issueCoverage(
    ticketableSpecs(spec.specs, original.not_ticketed),
    tasksOf(counted),
    presentStatements(original),
  );
}

function tasksOf(decomposition: DecompositionResult) {
  return decomposition.stories.flatMap((story) => story.tasks);
}

function filingResult(
  number: number,
  work: ProceedWork,
  context: FilingContext,
): NodeResult {
  const extras: Record<string, string> = context.nothingRemaining
    ? { "Lore-Issues": "0", "Lore-Issues-Result": "nothing to ticket" }
    : {
        "Lore-Story-Issue": String(number),
        "Lore-Issues": String(1 + work.tasks.length),
      };

  return { outcome: "success", extras };
}

function emptyWork(planTitle: string): ProceedWork {
  return {
    outcome: "proceed",
    story: { title: `User story: ${planTitle}`, labels: [] },
    tasks: [],
  };
}

function logEvent(line: string): void {
  console.log(eventLine(line));
}
