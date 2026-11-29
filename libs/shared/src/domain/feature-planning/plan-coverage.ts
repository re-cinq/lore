// How much of an approved plan its spec carries: every statement that specifies a plan block ends its link group with that block's link, and the coverage check on the feature-planning line counts which blocks no statement links.

import { trailingLinkHrefs } from "../spec-link-parser.js";
import { segmentStatements } from "../spec-segment.js";

interface ViewBlock {
  id: string;
  type: string;
  text: string;
  /** A plan block's own properties; a question and its answers share a `questionId`. */
  props?: Record<string, unknown>;
}

interface ViewSection {
  slot: string;
  blocks: ViewBlock[];
}

/** The plan as lore-api reads it for its agents (planning-document's `readView`), narrowed to what coverage reads. */
export interface PlanView {
  sections: ViewSection[];
}

export interface CitableBlock {
  id: string;
  slot: string;
  kind: string;
  text: string;
  /** What a person answered a question with, which settles it; absent on an open question and on every other block. */
  answer?: string;
  /** What a statement cites: the plan page, anchored on the block. */
  link: string;
}

/** The file the spec writer and the coverage check read: every block of the approved plan a spec statement must cite. */
export interface CitablePlan {
  plan_url: string;
  blocks: CitableBlock[];
}

// A prototype is something to look at, a heading only names what follows it, and an answer is cited through its question.
const UNCITABLE_SLOTS = new Set(["prototype"]);
const UNCITABLE_KINDS = new Set(["heading", "answer"]);

export function citablePlan(view: PlanView, planUrl: string): CitablePlan {
  const sections = view.sections.filter(
    (section) => !UNCITABLE_SLOTS.has(section.slot),
  );

  return {
    plan_url: planUrl,
    blocks: sections.flatMap((section) => citableBlocksOf(section, planUrl)),
  };
}

function citableBlocksOf(
  section: ViewSection,
  planUrl: string,
): CitableBlock[] {
  const citable = section.blocks.filter(
    (block) => !UNCITABLE_KINDS.has(block.type) && block.text.trim() !== "",
  );

  const answers = answersOf(section.blocks);

  return citable.map((block) => ({
    id: block.id,
    slot: section.slot,
    kind: block.type,
    text: block.text,
    ...answerOf(block, answers),
    link: `${planUrl}#${block.id}`,
  }));
}

// Per section and by `questionId`, as plan.md renders them, so the blocks and plan.md name the same questions answered. An answer that names no question is filed nowhere, so it can settle none.
function answersOf(blocks: readonly ViewBlock[]): Map<string, string[]> {
  const byQuestion = new Map<string, string[]>();

  for (const block of blocks) {
    const questionId = questionIdOf(block);

    if (block.type === "answer" && questionId && block.text.trim() !== "") {
      byQuestion.set(questionId, [
        ...(byQuestion.get(questionId) ?? []),
        block.text.trim(),
      ]);
    }
  }

  return byQuestion;
}

/** The question a question or answer block belongs to; null for a block that names none, which a new block does until it is given one. */
function questionIdOf(block: ViewBlock): string | null {
  const questionId = block.props?.questionId;

  return typeof questionId === "string" && questionId !== ""
    ? questionId
    : null;
}

function answerOf(
  block: ViewBlock,
  answers: Map<string, string[]>,
): { answer?: string } {
  const questionId = block.type === "question" ? questionIdOf(block) : null;
  const answer = questionId ? answers.get(questionId) : undefined;

  return answer ? { answer: answer.join(" ") } : {};
}

/** A block as the spec writer reads it: a question says whether the plan's people settled it, because a settled one is written as a requirement and an open one stays open. */
export function writerText(block: CitableBlock): string {
  if (block.kind !== "question") {
    return block.text;
  }

  return block.answer
    ? `Settled question: ${block.text} Answer: ${block.answer}`
    : `Open question: ${block.text}`;
}

export interface PlanCoverage {
  total: number;
  cited: number;
  missing: CitableBlock[];
}

/** Which of the plan's blocks the spec files cite. Only a statement's trailing link group counts, as for test links, and only links to this plan's page: a spec several plans amended keeps each plan's citations apart. */
export function planCoverage(
  blocks: CitableBlock[],
  specFiles: string[],
): PlanCoverage {
  const citedLinks = new Set(specFiles.flatMap(trailingLinksOf));
  const missing = blocks.filter((block) => !citedLinks.has(block.link));

  return {
    total: blocks.length,
    cited: blocks.length - missing.length,
    missing,
  };
}

function trailingLinksOf(specFile: string): string[] {
  return segmentStatements(specFile).flatMap((statement) =>
    trailingLinkHrefs(statement.text),
  );
}

/** The coverage as the spec writer's next round and the spec PR's body read it. */
export function coverageBrief({ total, cited, missing }: PlanCoverage): string {
  const summary = `${cited} of ${total} plan blocks are cited by a spec statement.`;

  if (missing.length === 0) {
    return `## Plan coverage\n\n${summary}\n`;
  }

  return [
    "## Plan coverage",
    "",
    `${summary} Not cited yet:`,
    "",
    ...missing.map(missingLine),
    "",
  ].join("\n");
}

// The whole text, on one line: a line break inside it would end the list item, and the writer needs every word of what it must specify.
function missingLine(block: CitableBlock): string {
  const oneLine = writerText(block).replace(/\s+/g, " ").trim();

  return `- ${block.slot} (${block.kind}): ${oneLine} — cite ${block.link}`;
}

/** How many times a coverage check may send its agent back before the line goes on with the gaps listed: the spec writer before the spec PR opens, decompose before the run settles. The feature-planning line's `spec-coverage → write` and `issue-coverage → decompose` edges carry the same budget as their backstop. */
export const COVERAGE_ROUNDS = 3;

interface Visit {
  nodeId: string;
  report: { outcome: string } | null;
}

// A person acting grants a fresh budget, the same way the floor's own iteration_max counts only the visits since one did.
const HUMAN_NODES = new Set(["author", "merged"]);

/** The handbacks the coverage check at `coverageNode` spent since a person last acted on the run, oldest visit first. */
export function coverageRoundsSpent(
  visits: Visit[],
  coverageNode: string,
): number {
  const lastHuman = visits.findLastIndex((visit) =>
    HUMAN_NODES.has(visit.nodeId),
  );
  const sinceLastHuman = visits.slice(lastHuman + 1);

  return sinceLastHuman.filter(
    (visit) =>
      visit.nodeId === coverageNode &&
      visit.report?.outcome === "changes_requested",
  ).length;
}
