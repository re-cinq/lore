// The plan as the file its planning pod edits (ADR-047): rendered from the live document when the pod asks, and turned back into agent ops when the edited file returns — a draft and the sections a Refine adds are written straight in, and a Refine's edits to existing sections are proposed one paragraph at a time, each read and taken under the paragraph it is about.

import {
  blocksOfType,
  markdownToOps,
  partitionSections,
  planToMarkdown,
  plainText,
  readView,
  refineUsesSchema,
  templateFor,
  type AgentOp,
  type MarkdownProblem,
  type ReadView,
} from "@re-cinq/planning-document";
import type { BlockJson } from "@re-cinq/planning-document";
import type {
  FailRequest,
  OpsRequest,
  PassRequest,
} from "@re-cinq/planning-sync";
import type { LivePlan } from "../../outbound/plans/live-plan.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { OpenFinding } from "@re-cinq/lore-shared/project/plans/plan-briefs.js";
import type { PlanSnapshot } from "@re-cinq/lore-shared/project/plans/floor-plan-verbs.js";
import type {
  RefineAsk,
  RefineAsks,
} from "@re-cinq/lore-shared/project/plans/refine-asks.js";
import type { PlanStoryContext } from "@re-cinq/lore-shared/project/plans/plan-story.js";
import { citablePlan } from "@re-cinq/lore-shared/feature-planning/plan-coverage.js";
import { planUrlOf } from "@re-cinq/lore-shared/feature-planning/plan-url.js";

export interface PlanFilePorts {
  /** The plan as it stands in its live document, which people may be editing right now. */
  livePlan(planId: string): Promise<LivePlan>;
  /** The plan's user story with the issue's own words, null for a plan with none: the agents read it as context, never as the plan. */
  story(planId: string): Promise<PlanStoryContext | null>;
  /** The pending Refine: the ask reaches the agent and the pass end here, never in the run's bag. */
  refineAsks: Pick<RefineAsks, "pending" | "clear">;
  /** The agent's writes into the live document; what they return is not this module's to read. */
  writer: {
    applyOps(request: OpsRequest): Promise<unknown>;
    /** One pass's answer: the sections it adds are written straight in, and its edits to existing sections wait as one change per paragraph, each read and taken where it lands. */
    proposeChanges(request: PassRequest): Promise<unknown>;
    /** A Refine whose pass stopped before it answered: the section says why, and can be asked again. */
    failRefine(request: FailRequest): Promise<unknown>;
    /** A Refine its pass answered: the section stops waiting, and what the pass used is marked used. */
    finishRefine(request: {
      planId: string;
      slot: string;
      uses: unknown;
    }): Promise<unknown>;
  };
}

export interface PlanFileSubmission {
  actor: string;
  markdown: string;
  /** The Refine this pass answers, as its run recorded it; null for a draft. */
  refine: { slot: string; baseHash: string; uses?: unknown } | null;
}

export type PlanFileProblem = MarkdownProblem;

export interface PlanFileOutcome {
  written: number;
  problems: PlanFileProblem[];
}

export async function planMarkdown(
  planId: string,
  ports: Pick<PlanFilePorts, "livePlan">,
): Promise<string> {
  const { meta, blocks } = await ports.livePlan(planId);

  return planToMarkdown(blocks, templateFor(meta.type));
}

/** The plan a spec pass is handed, read once so plan.md and the blocks its spec must cite are the same plan. */
export async function planSnapshot(
  plan: { id: string; repo: string },
  ports: Pick<PlanFilePorts, "livePlan">,
  uiUrl: string | undefined,
): Promise<PlanSnapshot> {
  const { meta, blocks } = await ports.livePlan(plan.id);
  const planMarkdown = planToMarkdown(blocks, templateFor(meta.type));
  const planUrl = planUrlOf(uiUrl, plan.repo, plan.id);

  const openFindings = openFindingsOf(blocks);

  return planUrl
    ? {
        planMarkdown,
        openFindings,
        citablePlan: citablePlan(readView(blocks), planUrl),
      }
    : { planMarkdown, openFindings };
}

/** The findings nobody has resolved, read off the blocks rather than the agent view: `readView` drops margin notes, so a finding is invisible to every reader that goes through it. */
function openFindingsOf(blocks: readonly BlockJson[]): OpenFinding[] {
  return partitionSections(blocks).flatMap(({ slot, blocks: inSection }) =>
    blocksOfType(inSection, "finding")
      .filter((finding) => !finding.props.resolved)
      .map((finding) => openFinding(slot, finding)),
  );
}

type FindingBlock = ReturnType<typeof blocksOfType<"finding">>[number];

function openFinding(slot: string, finding: FindingBlock): OpenFinding {
  const { findingId, severity, why } = finding.props;

  return {
    findingId,
    slot,
    severity,
    text: plainText(finding.content),
    why,
  };
}

export async function planAgentView(
  planId: string,
  ports: PlanFilePorts,
): Promise<ReadView & { refine?: PendingRefine; story?: PlanStoryContext }> {
  const [{ blocks }, refine, story] = await Promise.all([
    ports.livePlan(planId),
    ports.refineAsks.pending(planId),
    ports.story(planId),
  ]);

  const asked = refine ? askedOf(refine) : null;

  return {
    ...readView(blocks),
    ...(asked ? { refine: asked } : {}),
    ...(story ? { story } : {}),
  };
}

/** What a pass is asked to refine: its sections and what the agent is told to do with them. `slot` and `title` are the first section, which an agent prompt that reads one section keeps reading. */
export interface PendingRefine {
  sections: { slot: string; title: string }[];
  slot: string;
  title: string;
  brief: string;
}

function askedOf({ sections, brief }: RefineAsk): PendingRefine | null {
  const first = sections.at(0);

  return first
    ? {
        sections: sections.map(({ slot, title }) => ({ slot, title })),
        slot: first.slot,
        title: first.title,
        brief,
      }
    : null;
}

/** Writes what the edited file changed. A file with problems and nothing writable is refused whole, so a broken pass reads as a failure rather than as a silent no-op. */
export async function applyPlanFile(
  planId: string,
  submission: PlanFileSubmission,
  ports: PlanFilePorts,
): Promise<PlanFileOutcome> {
  const read = await readFile(planId, submission.markdown, ports);
  const ops = [...read.ops];

  enforceTrue(
    ops.length > 0 || read.problems.length === 0,
    apiError(400, { problems: read.problems }),
    "plan.md holds nothing that could be written",
  );
  await write(
    { planId, actor: submission.actor, ops },
    submission.refine,
    ports.writer,
  );

  return { written: ops.length, problems: read.problems };
}

async function readFile(
  planId: string,
  markdown: string,
  ports: PlanFilePorts,
): Promise<ReturnType<typeof markdownToOps>> {
  const { meta, blocks } = await ports.livePlan(planId);

  return markdownToOps(markdown, blocks, templateFor(meta.type));
}

/** What one pass writes, before it is known whether it lands as edits or as a proposal. */
interface FileWrite {
  planId: string;
  actor: string;
  ops: AgentOp[];
}

type Refine = NonNullable<PlanFileSubmission["refine"]>;

// A Refine always gets its answer, even an empty one, so the section never waits on an ask nobody will answer.
async function write(
  fileWrite: FileWrite,
  refine: Refine | null,
  writer: PlanFilePorts["writer"],
): Promise<void> {
  if (refine) {
    await propose(fileWrite, refine, writer);

    return;
  }

  if (fileWrite.ops.length > 0) {
    await writer.applyOps(fileWrite);
  }
}

async function propose(
  { planId, actor, ops }: FileWrite,
  { slot, baseHash, uses }: Refine,
  writer: PlanFilePorts["writer"],
): Promise<void> {
  await writer.proposeChanges({
    planId,
    actor,
    asked: { slot, baseHash },
    uses: refineUsesSchema.parse(uses ?? {}),
    ops,
  });
}
