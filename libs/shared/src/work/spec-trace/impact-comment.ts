/** Renders the sticky PR summary comment (find-by-marker, update-in-place) for a trace-impact report — the prose/narration half. */

import {
  hasResolvedContent,
  type ImpactStatement,
} from "./impact-statement.js";
import type { ImpactReport, OrphanStatement } from "./impact-types.js";
import { dedupeRows, specSections } from "./impact-comment-sections.js";

/** HTML-comment marker that makes the PR summary comment sticky (updated in place). */
export const IMPACT_COMMENT_MARKER = "<!-- lore-trace-impact -->";

const COMMENT_HEADER = "## 🔍 Lore Spec Impact";

export function buildImpactComment(report: ImpactReport): string {
  const suppressed = suppressedComment(report);

  if (suppressed !== undefined) {
    return suppressed;
  }

  const findings = commentFindings(report);
  const orphaned = report.orphaned.filter(hasResolvedContent);
  const { strong, weak } = evidenceSplit(findings);

  if (!findings.length && !orphaned.length) {
    return emptyImpactComment(report);
  }

  return populatedImpactComment(report, { findings, orphaned, strong, weak });
}

/** The two fixed-text cases that short-circuit rendering entirely: no graph, or an unsupported client protocol. */
function suppressedComment(report: ImpactReport): string | undefined {
  if (report.status === "unavailable") {
    return `${COMMENT_HEADER}\n\nGraph not available for this repo yet — skipping impact analysis. No action needed.\n\n${IMPACT_COMMENT_MARKER}\n`;
  }

  if (report.protocol !== undefined && report.protocol < 2) {
    return `${COMMENT_HEADER}\n\nThis repo's \`.github/workflows/lore-trace-impact.yml\` is version 1, which computed its diff against the base-branch tip instead of the merge base — so it reported every commit merged to the base since the branch point as a change of this PR. Findings from it were unreliable and are suppressed. Update the workflow to re-enable this check.\n\n${IMPACT_COMMENT_MARKER}\n`;
  }

  return undefined;
}

function commentFindings(report: ImpactReport): ImpactStatement[] {
  return dedupeRows(report.statements.filter(hasResolvedContent));
}

/** Linked by a spec, or run only by a test file that validates other statements too. */
const WEAK_EVIDENCE = new Set<ImpactStatement["evidence"]>([
  "file-coverage",
  "test-link",
  "file-link",
]);

function evidenceSplit(findings: ImpactStatement[]): {
  strong: ImpactStatement[];
  weak: ImpactStatement[];
} {
  return {
    strong: findings.filter(
      (s) => s.evidence === "statement-edit" || s.evidence === "coverage",
    ),
    weak: findings.filter((s) => WEAK_EVIDENCE.has(s.evidence)),
  };
}

/** Same footer as a populated result — otherwise a run that skipped every file for want of a baseline looks identical to a clean "found nothing" run. */
function emptyImpactComment(report: ImpactReport): string {
  return [
    COMMENT_HEADER,
    "",
    describeExamined(report),
    ...commentFooterLines(report),
  ].join("\n");
}

interface CommentFindings {
  findings: ImpactStatement[];
  orphaned: OrphanStatement[];
  strong: ImpactStatement[];
  weak: ImpactStatement[];
}

/** Renders the sticky PR summary comment (find-by-marker, update-in-place); formatting lives here so it is unit-tested, not buried in workflow YAML. */
function populatedImpactComment(
  report: ImpactReport,
  { findings, orphaned, strong, weak }: CommentFindings,
): string {
  const notes = report.examined ? docNotes(report.examined) : [];

  return [
    `${COMMENT_HEADER} — advisory`,
    "",
    commentIntro(findings),
    ...(strong.length ? specSections(strong) : []),
    ...weakSignalLines(weak),
    ...(notes.length ? ["", notes.join(" ")] : []),
    ...orphanWarningLines(orphaned),
    ...commentFooterLines(report),
  ].join("\n");
}

/** Say what was actually examined — a bare "No spec impact detected" over ungraphed files reads as a clean bill of health and taught people to skim past this check. */
function describeExamined(report: ImpactReport): string {
  const seen = report.examined;

  if (!seen) {
    return "No spec impact detected for this PR.";
  }
  const parts = filesExamined(seen);

  const notes = docNotes(seen);

  if (seen.docs) {
    // Only claim nothing moved when nothing did — asserting it beside a nonzero changed-statement count is the contradiction that teaches people to stop reading.
    parts.push(
      notes.length
        ? `Also read **${seen.docs} changed spec/ADR** at statement level.`
        : `Also read **${seen.docs} changed spec/ADR** at statement level; no projected statement changed.`,
    );
  }

  parts.push(...notes);

  return parts.join(" ");
}

/** How many changed files had graph data, how many had none, and how many were left out of the line-precise lookup, which are not files no test run covers. */
function filesExamined(seen: NonNullable<ImpactReport["examined"]>): string[] {
  const skipped = seen.skipped ?? 0;
  // Docs are examined at statement level (neither "had graph data" nor blind); clamped since a doc could also carry line data.
  const blind = Math.max(
    0,
    seen.files - seen.withGraphData - seen.docs - skipped,
  );

  return [
    `Examined **${seen.files} changed file(s)**: ${seen.withGraphData} had graph data (no coupling found), ${blind} had none — no ingested test run covers them, so this check cannot speak for them.`,
    ...(skipped
      ? [
          `${skipped} more had their line-precise coverage lookup skipped (the footer says why), so this check cannot speak for their changed lines.`,
        ]
      : []),
  ];
}

function commentIntro(findings: ImpactStatement[]): string {
  const specCount = new Set(findings.map((s) => s.specPath)).size;
  const untouched = findings.filter((s) => !s.testsTouched).length;
  const untouchedNote = untouched
    ? `, and **${untouched}** of them ${untouched === 1 ? "has" : "have"} validating tests this PR does not change.`
    : ", and changes the validating tests alongside every one of them.";

  return `This PR touches **${findings.length} statement(s)** across **${specCount} spec(s)**${untouchedNote}`;
}

function weakSignalLines(weak: ImpactStatement[]): string[] {
  if (!weak.length) {
    return [];
  }

  return [
    "",
    `<details><summary>Weaker signals (${weak.length}) — linked by a spec, or run only by a test file that validates other statements too</summary>`,
    ...specSections(weak),
    "",
    "</details>",
  ];
}

function orphanWarningLines(orphaned: OrphanStatement[]): string[] {
  if (!orphaned.length) {
    return [];
  }

  return [
    "",
    `### ⚠ Coverage warnings (${orphaned.length})`,
    ...orphaned.map(
      (o) =>
        `- **${o.specTitle}** lost its only coverage — was \`${o.wasCoveredBy}\`, now deleted.`,
    ),
  ];
}

/** Provenance sub-line plus the sticky marker, shared by every rendered variant. It says what the check does not look at: whether this PR removes a statement's only coverage, which needs every statement's whole coverage footprint. */
function commentFooterLines(report: ImpactReport): string[] {
  return [
    "",
    `<sub>Deterministic · ${describeBaseline(report)} · no tests run by this check · removed coverage is not checked</sub>`,
    "",
    IMPACT_COMMENT_MARKER,
    "",
  ];
}

/** Doc-side populations counted rather than listed, reported even when nothing else is so a bounded output never reads as empty. */
function docNotes(seen: NonNullable<ImpactReport["examined"]>): string[] {
  const notes: string[] = [];

  if (seen.changedWithoutTests) {
    notes.push(
      `**${seen.changedWithoutTests} changed statement(s)** had no validating test, so no coverage broke.`,
    );
  }

  if (seen.newStatements) {
    notes.push(
      `**${seen.newStatements} new statement(s)** have no test link yet.`,
    );
  }

  return notes;
}

/** The provenance line: says which commit the graph's ranges belong to, or plainly that the repo has never been stamped (was silently `graph @ unknown` before). */
function describeBaseline(report: ImpactReport): string {
  const skipNote = skipNoteOf(report);

  if (!report.graphCommit) {
    return "graph baseline unknown (no ingested test run has stamped this repo) — line-precise coupling skipped";
  }
  const at = report.graphCommitAt
    ? ` (projected ${report.graphCommitAt.slice(0, 10)})`
    : "";

  return `graph @ \`${report.graphCommit.slice(0, 7)}\`${at}${skipNote}`;
}

/** Why files were left out of the line-precise lookup: changed since the graph saw them, aligned against a baseline the graph has moved past, or with definitions the graph mirrored again after its baseline. */
function skipNoteOf(report: ImpactReport): string {
  const skipped = report.skipped ?? [];
  const unaligned = skipped.filter((s) => s.reason === "unaligned").length;
  const moved = skipped.some((s) => s.reason === "baseline-moved");
  const recoded = skipped.filter((s) => s.reason === "code-moved").length;

  return [
    unaligned
      ? ` · ${unaligned} file(s) skipped: changed since the graph last saw them, so their line numbers no longer line up`
      : "",
    moved
      ? " · line-precise coupling skipped: this run aligned its files against another baseline than the graph now holds, so re-run the check"
      : "",
    recoded
      ? ` · ${recoded} file(s) skipped: their code was mirrored again after the graph's baseline, so their covered lines cannot be placed until the next test report`
      : "",
  ].join("");
}
