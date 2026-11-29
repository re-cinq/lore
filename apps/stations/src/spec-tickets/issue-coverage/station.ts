// After the issues station files a plan's tickets, counts which testable statements of the merged spec no task names, and sends decompose back with only those until the coverage round budget is spent; then the run settles with the gaps listed on the story issue, which issues rewrites once when it lists them wrongly.

import {
  defineStation,
  type Brief,
  type Handle,
  type Report,
  type RunningStation,
  type Tools,
} from "@re-cinq/floor-station";
import {
  COVERAGE_ROUNDS,
  coverageRoundsSpent,
} from "@re-cinq/lore-shared/feature-planning/plan-coverage.js";
import {
  issueCoverage,
  issueCoverageBrief,
  storyCoverageOf,
  ticketableSpecs,
} from "@re-cinq/lore-shared/feature-planning/issue-coverage.js";
import {
  parseDecomposition,
  type DecompTask,
  type DecompositionResult,
} from "@re-cinq/lore-shared/feature-planning/decomposition-result.js";
import {
  groundingBrief,
  type GroundedFile,
} from "@re-cinq/lore-shared/feature-planning/grounding.js";
import { parseModelJson } from "@re-cinq/lore-shared/feature-planning/model-json.js";
import { eventLine } from "@re-cinq/lore-assembly-lines";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { specFilingKey } from "@re-cinq/lore-shared/spec-tickets/floor-spec-tickets.js";
import {
  actionableDecomposition,
  presentStatements,
} from "@re-cinq/lore-shared/spec-tickets/implementation-tasks.js";
import { withoutDriftIn } from "@re-cinq/lore-shared/spec-tickets/grounded-statements.js";
import { specFilesOfRun } from "@re-cinq/lore-shared/feature-planning/spec-plan-path.js";
import {
  decomposedSpecs,
  type DecomposedSpecs,
} from "../../planning/file-issues/decomposed-spec.js";
import {
  coverageDeps,
  type CoverageDeps,
} from "../../planning/coverage-deps.js";
import {
  addedAcross,
  findingsIn,
  groundedText,
} from "../../planning/grounded-text.js";

const SUCCESS: Report = { outcome: "success" };
/** The story issue disagrees with the count: the line sends this to issues, which rewrites the story, not to decompose. */
const STORY_STALE = "story_stale";

export function issueCoverageHandle(deps: CoverageDeps): Handle {
  return async (brief, tools) => {
    try {
      const coverage = await coverageOfDecomposition(deps, brief, tools);

      // A plan naming no spec, or a spec not on the branch, leaves nothing to count.
      if (!coverage) {
        return SUCCESS;
      }
      await tools.produce("issue_coverage", coverage.brief);

      const report = await verdict(deps, brief.visitId, coverage.gaps);

      return report.outcome === "success"
        ? filedInFull(deps, brief, coverage.missing)
        : report;
    } catch (err) {
      console.log(
        eventLine(`issue-coverage failed: ${(err as Error).message}`),
      );

      return { outcome: "failed", error: (err as Error).message };
    }
  };
}

interface CountedDecomposition {
  /** The coverage entries the story issue owes, one per statement no task names. */
  missing: string[];
  /** Statements no task names, plus names the tasks give that are not on main. */
  gaps: number;
  brief: string;
}

async function coverageOfDecomposition(
  deps: CoverageDeps,
  brief: Brief,
  tools: Tools,
): Promise<CountedDecomposition | undefined> {
  const verified = Boolean(brief.needs.verified_decomposition);
  const decomposition = await decompositionOf(tools, brief.needs);
  const spec = await specOf(deps, brief, tools, decomposition);

  if (!spec) {
    return undefined;
  }
  const actionable = verified
    ? actionableDecomposition(decomposition, brief.needs.spec_path)
    : decomposition;

  return countedOnTree(deps, brief, { spec, actionable, verified });
}

interface CountInput {
  spec: DecomposedSpecs;
  actionable: DecompositionResult;
  verified: boolean;
}

/** Counts the decomposition on the tree it was read at; on the spec-tickets line a statement naming code this repository does not hold is drift, not a gap a task owes. */
async function countedOnTree(
  deps: CoverageDeps,
  brief: Brief,
  { spec, actionable, verified }: CountInput,
): Promise<CountedDecomposition> {
  const { repo, branch } = parseGitRef(brief.needs.target);
  const ref = verified ? actionable.spec_commit! : branch;
  const tree = await deps.listTree(repo, ref);
  const counted = verified
    ? withoutDriftStatements(spec, actionable, tree)
    : { spec, actionable };
  const grounded = await groundedTasks(counted.actionable, tree, (path) =>
    deps.readSpec(repo, path, ref),
  );

  return countedIn(counted.spec, counted.actionable, grounded, {
    implementationVerified: verified,
  });
}

function withoutDriftStatements(
  spec: DecomposedSpecs,
  actionable: DecompositionResult,
  tree: readonly string[],
): { spec: DecomposedSpecs; actionable: DecompositionResult } {
  const grounded = withoutDriftIn(spec, actionable, tree, (line) =>
    console.log(eventLine(line)),
  );

  return { spec: grounded.spec, actionable: grounded.decomposition };
}

/** Every spec the plan's spec PR wrote, at the commit the decomposition read, or at the branch when it names none. */
async function specOf(
  deps: CoverageDeps,
  brief: Brief,
  tools: Tools,
  decomposition: DecompositionResult,
): Promise<DecomposedSpecs | undefined> {
  const { repo, branch } = parseGitRef(brief.needs.target);
  // A run started before the line gave this station the spec plan counts spec_path's spec alone.
  const specPlan = brief.needs.spec_plan
    ? (await tools.read("spec_plan")).toString("utf8")
    : undefined;

  return decomposedSpecs((path, ref) => deps.readSpec(repo, path, ref), {
    repo,
    branch,
    specFiles: specFilesOfRun(brief.needs.spec_path, specPlan),
    commit: decomposition.spec_commit,
    planId: brief.needs.plan_id,
  });
}

/** Each task's text, the plan it quotes first, grounded on the base branch. */
function groundedTasks(
  decomposition: DecompositionResult,
  tree: readonly string[],
  read: (path: string) => Promise<string | null>,
): Promise<GroundedFile[]> {
  const tasks = decomposition.stories.flatMap((story) => story.tasks);
  const texts = tasks.map((task) => ({ path: task.id, text: taskText(task) }));
  const added = addedAcross(texts);

  return Promise.all(
    texts.map((text) => groundedText(text, tree, read, added)),
  );
}

/** The target file leads, written as the issue writes it, so a target main lacks is reported as the issue's first line. */
function taskText(task: DecompTask): string {
  return [
    task.file_path ? `Target file: \`${task.file_path}\`` : undefined,
    task.changes,
    ...(task.plan_quotes ?? []),
    task.context,
    ...(task.acceptance_criteria ?? []),
    task.test_plan,
    task.title,
    task.description,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n");
}

async function decompositionOf(
  tools: Tools,
  needs: Record<string, string>,
): Promise<DecompositionResult> {
  const raw = (
    await tools.read(
      needs.verified_decomposition ? "verified_decomposition" : "decomposition",
    )
  ).toString("utf8");

  return parseDecomposition(parseModelJson(raw));
}

function countedIn(
  spec: DecomposedSpecs,
  decomposition: DecompositionResult,
  grounded: readonly GroundedFile[],
  options: { implementationVerified: boolean },
): CountedDecomposition {
  const counted = issueCoverage(
    ticketableSpecs(spec.specs, decomposition.not_ticketed),
    decomposition.stories.flatMap((story) => story.tasks),
    options.implementationVerified ? presentStatements(decomposition) : [],
  );

  const coverage = issueCoverageBrief(counted, spec.linkOf, options);

  return {
    missing: storyCoverageOf(coverage, [], ""),
    gaps: counted.missing.length + findingsIn(grounded),
    brief: coverage + groundingBrief(grounded),
  };
}

/** Every statement named and every name on main, or the budget spent, settles the run; otherwise decompose goes round again. */
async function verdict(
  deps: CoverageDeps,
  visitId: string,
  gaps: number,
): Promise<Report> {
  if (gaps === 0) {
    return SUCCESS;
  }
  const spent = coverageRoundsSpent(
    await deps.visitsOf(visitId),
    "issue-coverage",
  );

  return spent < COVERAGE_ROUNDS ? { outcome: "changes_requested" } : SUCCESS;
}

// A run settling on a story whose comments were lost or never written would leave people a half list: issues rewrites it once, and a story still wrong after that fails the run.
async function filedInFull(
  deps: CoverageDeps,
  brief: Brief,
  missing: readonly string[],
): Promise<Report> {
  const planId = filingKeyOf(brief.needs);
  const filed = planId
    ? await deps.filedCoverage(parseGitRef(brief.needs.target).repo, planId)
    : null;

  if (!filed || filed.join("\n") === missing.join("\n")) {
    return SUCCESS;
  }
  const rewritten = await storyRewritesSpent(deps, brief.visitId);

  return {
    outcome: rewritten > 0 ? "failed" : STORY_STALE,
    error: `the story issue lists ${filed.length} of the ${missing.length} statements no task names; rerun issues to rewrite it`,
  };
}

/** How often this run already sent the story back to issues. */
async function storyRewritesSpent(
  deps: CoverageDeps,
  visitId: string,
): Promise<number> {
  const visits = await deps.visitsOf(visitId);

  return visits.filter((visit) => visit.report?.outcome === STORY_STALE).length;
}

/** The key the story was filed under: the plan id, or on the spec-tickets line the spec's own. */
function filingKeyOf(needs: Record<string, string>): string | undefined {
  return (
    needs.plan_id ||
    (needs.spec_path ? specFilingKey(needs.spec_path) : undefined)
  );
}

export function startIssueCoverageStation(): RunningStation {
  return defineStation("issue-coverage", issueCoverageHandle(coverageDeps));
}
