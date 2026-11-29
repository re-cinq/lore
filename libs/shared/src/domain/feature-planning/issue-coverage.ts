// How much of a merged spec its task issues carry: every task names the spec.md lines where the statements it implements begin, its issue links each one, and the coverage check on the feature-planning line counts the testable statements no task names.

import { githubHost, githubUrls } from "../github-host.js";
import {
  buildIntroOrdinals,
  classifyByHeuristic,
  segmentStatements,
  type Statement,
} from "../spec-segment.js";
import { withoutTrailingLinkGroup } from "../spec-link-parser.js";
import type { SpecLine } from "./decomposition-result.js";

/** One testable part of the spec: the statements that start on one line, which a line link can name — a list item, or a paragraph's sentences together. */
export interface SpecPart {
  line: number;
  text: string;
}

export function specParts(specMd: string, planId?: string): SpecPart[] {
  const testable = writtenBy(testableStatements(specMd), planId);

  const textsByLine = new Map<number, string[]>();

  for (const statement of testable) {
    const line = lineOf(statement);

    textsByLine.set(line, [
      ...(textsByLine.get(line) ?? []),
      withoutTrailingLinkGroup(statement.text),
    ]);
  }

  return [...textsByLine].map(([line, texts]) => ({
    line,
    text: texts.join(" "),
  }));
}

// `Statement.line` is optional for hand-built doubles; segmentStatements always sets it.
function lineOf(statement: Statement): number {
  return statement.line ?? 1;
}

/** The part a cited line falls in: the last one starting at or before it. A line before every part names none, and is dropped rather than objected to. */
export function partAt(
  parts: readonly SpecPart[],
  line: number,
): SpecPart | undefined {
  return parts.findLast((part) => part.line <= line);
}

/** The parts some of `lines` fall in, once each, in spec order. */
export function partsNamed(
  parts: readonly SpecPart[],
  lines: readonly number[],
): SpecPart[] {
  const named = new Set(lines.map((line) => partAt(parts, line)));

  return parts.filter((part) => named.has(part));
}

/** One spec the plan's spec PR wrote, with its testable parts; the first of a list is the spec the plan is chiefly about. */
export interface SpecFile {
  file: string;
  parts: SpecPart[];
}

/** A part no task names; `file` only when it is not in the main spec, as tasks cite it. */
export type MissingPart = SpecPart & Pick<SpecLine, "file">;

export interface IssueCoverage {
  total: number;
  covered: number;
  missing: MissingPart[];
}

/** How tasks cite a spec of `specs`: the main one, first, by bare line; any other by its file. */
export function citedAs(
  specs: readonly SpecFile[],
  index: number,
): string | undefined {
  return index === 0 ? undefined : specs[index]?.file;
}

/** The file a bare cited line belongs to: the main spec's, the first. */
export function mainFileOf(specs: readonly SpecFile[]): string {
  return specs.at(0)?.file ?? "";
}

/** The lines among `cited` in `file`, a bare line being one of `mainFile`. */
export function linesIn(
  cited: readonly SpecLine[],
  file: string,
  mainFile: string,
): number[] {
  return cited
    .filter((line) => (line.file ?? mainFile) === file)
    .map(({ line }) => line);
}

/** Which testable parts of every spec some task names in its `spec_lines`. */
export function issueCoverage(
  specs: readonly SpecFile[],
  tasks: readonly { spec_lines?: SpecLine[] }[],
  present: readonly SpecLine[] = [],
): IssueCoverage {
  const cited = [...tasks.flatMap((task) => task.spec_lines ?? []), ...present];
  const mainFile = mainFileOf(specs);
  const missing = specs.flatMap((spec, index) => {
    const { parts } = spec;
    const file = citedAs(specs, index);
    const named = new Set(
      partsNamed(parts, linesIn(cited, spec.file, mainFile)),
    );
    const unnamed = parts.filter((part) => !named.has(part));

    return unnamed.map((part) => (file ? { file, ...part } : part));
  });
  const total = specs.reduce((sum, spec) => sum + spec.parts.length, 0);

  return { total, covered: total - missing.length, missing };
}

/** `specs` without the main spec's parts the decomposition lists as not ticketed, each named by the line it begins on: a statement about the document is no task's to name, so coverage asks decompose for none. */
export function ticketableSpecs(
  specs: readonly SpecFile[],
  leftOut: readonly { line: number }[] = [],
): SpecFile[] {
  const lines = new Set(leftOut.map(({ line }) => line));

  return specs.map((spec, index) =>
    index === 0
      ? { ...spec, parts: spec.parts.filter((part) => !lines.has(part.line)) }
      : spec,
  );
}

/** The spec.md a plan's `spec_path` names: the file itself, or the spec.md in the spec-kit directory. */
export function specFileOf(specPath: string): string {
  return specPath.endsWith(".md")
    ? specPath
    : `${specPath.replace(/\/+$/, "")}/spec.md`;
}

export interface StatementLinkInput {
  repo: string;
  file: string;
  /** The commit or branch the spec was read at, so the line is the one decompose saw. */
  ref: string;
  line: number;
  host?: string;
}

export function statementLink({
  repo,
  file,
  ref,
  line,
  host = githubHost(),
}: StatementLinkInput): string {
  return `${githubUrls(host).web}/${repo}/blob/${ref}/${file}#L${line}`;
}

/** The coverage as the story issue shows it and decompose's next round reads it. */
export function issueCoverageBrief(
  { total, covered, missing }: IssueCoverage,
  linkOf: (cited: SpecLine) => string,
  options: { implementationVerified?: boolean } = {},
): string {
  const summary = coverageSummary(covered, total, options);

  if (missing.length === 0) {
    return `## Spec coverage\n\n${summary}\n`;
  }

  return [
    "## Spec coverage",
    "",
    `${summary} Not covered yet:`,
    "",
    ...missing.map((part) => missingEntry(part, linkOf)),
    "",
  ].join("\n");
}

function coverageSummary(
  covered: number,
  total: number,
  options: { implementationVerified?: boolean },
): string {
  const suffix = options.implementationVerified
    ? " or verified implementation evidence"
    : "";

  return `${covered} of ${total} testable spec statements have a task${suffix}.`;
}

function missingEntry(
  { file, line, text }: MissingPart,
  linkOf: (cited: SpecLine) => string,
): string {
  return `- ${file ? `${file} ` : ""}line ${line}: ${text} — ${linkOf({ file, line })}`;
}

/** The spec's statements that state work a test can show: the ones a task, a coverage count or a planning run reads. */
export function testableStatements(specMd: string): Statement[] {
  const statements = segmentStatements(specMd);
  const introOrdinals = buildIntroOrdinals(statements);

  return statements.filter(
    (statement) =>
      classifyByHeuristic(statement, introOrdinals).testability === "testable",
  );
}

// A spec written before plan citations existed cites no plan at all, so it counts whole; one citing only other plans gives this plan nothing.
function writtenBy<T extends { text: string }>(
  statements: T[],
  planId: string | undefined,
): T[] {
  const citesAnyPlan = statements.some((statement) =>
    statement.text.includes("/plans/"),
  );

  if (!planId || !citesAnyPlan) {
    return statements;
  }

  return statements.filter((statement) =>
    statement.text.includes(`/plans/${planId}#`),
  );
}

// The story body carries the plan and its tasks too; coverage gets this much of it, comments take the rest.
const BODY_COVERAGE_BUDGET = 20_000;
// GitHub refuses a comment over 65,536 chars; the marker fits in what is left.
const COMMENT_BUDGET = 60_000;
const ENTRY = /^- (?:\S+ )?line \d+: /;

export interface CoverageSections {
  /** The coverage as it goes in the story body. */
  body: string;
  /** The entries that did not fit, one marked comment each, in order. */
  comments: string[];
}

export function coverageCommentMarker(planId: string, ordinal: number): string {
  return `<!-- lore-plan-coverage: ${planId}/${ordinal} -->`;
}

export function coverageSections(
  coverage: string,
  planId: string,
): CoverageSections {
  const lines = coverage.split("\n");
  const head = lines.filter((line) => !ENTRY.test(line) && line !== "");
  const entries = lines.filter((line) => ENTRY.test(line));
  const [inBody = [], ...overflow] = chunked(entries, BODY_COVERAGE_BUDGET);
  const rest = overflow.flat();
  const pointer = rest.length
    ? [`*${rest.length} more statements are listed in the comments below.*`, ""]
    : [];

  return {
    body: [...headOf(head), ...inBody, "", ...pointer].join("\n"),
    comments: chunked(rest, COMMENT_BUDGET).map((chunk, index) =>
      [coverageCommentMarker(planId, index + 1), "", ...chunk, ""].join("\n"),
    ),
  };
}

function headOf([heading = "", summary = ""]: string[]): string[] {
  return [heading, "", summary, ""];
}

function chunked(entries: readonly string[], budget: number): string[][] {
  const chunks: string[][] = [];
  let size = budget;

  for (const entry of entries) {
    if (size + entry.length + 1 > budget) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)?.push(entry);
    size += entry.length + 1;
  }

  return chunks;
}

/** The coverage entries the story issue lists: its body's, then its marked comments' in order. */
export function storyCoverageOf(
  body: string,
  comments: readonly string[],
  planId: string,
): string[] {
  const ordinalOf = (comment: string) =>
    comment.match(
      new RegExp(`^<!-- lore-plan-coverage: ${planId}/(\\d+) -->`),
    )?.[1];
  const marked = comments
    .map((comment) => ({ comment, ordinal: ordinalOf(comment) }))
    .filter((found) => found.ordinal !== undefined)
    .sort((a, b) => Number(a.ordinal) - Number(b.ordinal));

  return [
    ...coverageSectionOf(body),
    ...marked.flatMap(({ comment }) => comment.split("\n")),
  ].filter((line) => ENTRY.test(line));
}

const COVERAGE_HEADING = "## Spec coverage";

/** The lines of the body's coverage section alone: "Not ticketed" lists its statements in the same `- line N:` form, and they are not uncovered ones. */
function coverageSectionOf(body: string): string[] {
  const lines = body.split("\n");
  const start = lines.lastIndexOf(COVERAGE_HEADING);

  if (start === -1) {
    return [];
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));

  return end === -1 ? rest : rest.slice(0, end);
}

export type CoverageCommentWrite =
  | { kind: "create"; body: string }
  | { kind: "update"; id: number; body: string };

/** The writes that leave the story's coverage comments saying `comments`: a right one untouched, a missing one created, a leftover from a longer list emptied. */
export function coverageCommentWrites(
  filed: readonly { id: number; body: string }[],
  comments: readonly string[],
  planId: string,
): CoverageCommentWrite[] {
  const filedAt = (ordinal: number) =>
    filed.find((comment) =>
      comment.body.startsWith(coverageCommentMarker(planId, ordinal)),
    );
  const leftovers = filed.filter((comment) =>
    comment.body.startsWith(`<!-- lore-plan-coverage: ${planId}/`),
  ).length;

  return Array.from(
    { length: Math.max(comments.length, leftovers) },
    (_, index) => comments[index] ?? emptied(planId, index + 1),
  ).flatMap((body, index) => writeFor(filedAt(index + 1), body));
}

function emptied(planId: string, ordinal: number): string {
  return `${coverageCommentMarker(planId, ordinal)}\n\n*No more statements.*\n`;
}

function writeFor(
  existing: { id: number; body: string } | undefined,
  body: string,
): CoverageCommentWrite[] {
  if (!existing) {
    return [{ kind: "create", body }];
  }

  return existing.body === body
    ? []
    : [{ kind: "update", id: existing.id, body }];
}
