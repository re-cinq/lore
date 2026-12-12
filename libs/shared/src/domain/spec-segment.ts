/** Deterministic spec segmentation; must agree with rehype highlighter on (ordinal, text, kind). */

import { splitSentences } from "./spec-sentence-split.js";
import { sentenceLines, type LineSpanOf } from "./spec-sentence-lines.js";

export type StatementKind = "sentence" | "list-item";
export type Testability = "testable" | "untestable";
export type UntestableCategory =
  | "intro"
  | "vision"
  | "background"
  | "clarification"
  | "open-question"
  | "limitation"
  | "rationale";

export interface Statement {
  ordinal: number;
  text: string;
  kind: StatementKind;
  enclosingHeading: string | null;
  /** 1-based source line; optional for hand-built doubles in tests. */
  line?: number;
  /** The bold label the statement's paragraph opens with, without its colon (`Why this priority` for `**Why this priority:** …`); every sentence of that paragraph carries it, so a rule about the label reaches them all. */
  leadIn?: string;
}

export interface Classification {
  testability: Testability;
  category: UntestableCategory | null;
  matchedBySection: boolean;
}

function readListItemLines(
  lines: string[],
  startIndex: number,
): { combined: string; endIndex: number } {
  let combined = stripListMarker(lines[startIndex]);
  let index = startIndex;

  while (index + 1 < lines.length && !endsListItem(lines[index + 1])) {
    combined += " " + lines[index + 1].trim();
    index++;
  }

  return { combined: combined.replace(/\s+/g, " ").trim(), endIndex: index };
}

type StatementLineAction =
  "blank" | "heading" | "table" | "list-item" | "paragraph";

/** Classifies a non-fence, non-blank-checked line by which segmentation action it triggers. */
function classifyStatementLine(line: string): StatementLineAction {
  if (line.trim() === "") {
    return "blank";
  }

  if (isHeading(line)) {
    return "heading";
  }

  if (isTableRow(line)) {
    return "table";
  }

  if (isListItem(line)) {
    return "list-item";
  }

  return "paragraph";
}

function stripListMarker(line: string): string {
  return line.replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/, "").trim();
}

function endsListItem(line: string): boolean {
  if (line.trim() === "" || isListItem(line)) {
    return true;
  }

  if (isHeading(line) || isTableRow(line)) {
    return true;
  }

  return /^\s*```/.test(line);
}

function isListItem(line: string): boolean {
  return /^\s*(?:[-*+]\s+|\d+\.\s+)/.test(line);
}

function isHeading(line: string): boolean {
  return /^#{1,6}\s+\S/.test(line);
}

function isTableRow(line: string): boolean {
  const t = line.trim();

  return t.startsWith("|") && t.endsWith("|") && t.length >= 2;
}

function parseHeading(line: string): string {
  return line.replace(/^#{1,6}\s+/, "").trim();
}

type StatementLineHandler = (
  lines: string[],
  i: number,
  line: string,
) => number;

/** Line-by-line statement accumulator behind `segmentStatements`. */
class StatementAccumulator {
  private statements: Statement[] = [];
  /** Each statement's own lines, by ordinal: kept beside the statements, whose `line` stays the paragraph's first line as the vendored parser has it. */
  readonly spans: LineSpanOf[] = [];
  private ordinal = 0;
  private currentHeading: string | null = null;
  private inFence = false;
  private paragraphLines: string[] = [];
  private paragraphStartLine = 0;

  private flushParagraph(): void {
    if (this.paragraphLines.length === 0) {
      return;
    }
    const paragraph = this.paragraphLines;
    const para = paragraph.join(" ");
    const leadIn = paragraphLeadIn(para);
    const sentences = splitSentences(para);
    const spans = sentenceLines(paragraph, this.paragraphStartLine, sentences);

    this.paragraphLines = [];
    sentences.forEach((sentence, index) =>
      this.pushSentence(sentence, { ...spans[index], leadIn }),
    );
  }

  private pushSentence(
    text: string,
    { leadIn, ...span }: LineSpanOf & { leadIn: string | undefined },
  ): void {
    this.spans.push(span);
    this.statements.push({
      ordinal: this.ordinal++,
      text,
      kind: "sentence",
      enclosingHeading: this.currentHeading,
      line: this.paragraphStartLine,
      ...(leadIn === undefined ? {} : { leadIn }),
    });
  }

  private pushListItemStatement(
    text: string,
    { line, endLine }: LineSpanOf,
  ): void {
    if (!text) {
      return;
    }
    this.statements.push({
      ordinal: this.ordinal++,
      text,
      kind: "list-item",
      enclosingHeading: this.currentHeading,
      line,
    });
    this.spans.push({ line, endLine });
  }

  private appendParagraphLine(line: string, lineNumber: number): void {
    if (this.paragraphLines.length === 0) {
      this.paragraphStartLine = lineNumber;
    }
    this.paragraphLines.push(line.trim());
  }

  private readonly actionHandlers: Record<
    StatementLineAction,
    StatementLineHandler
  > = {
    blank: (_lines, i) => {
      this.flushParagraph();

      return i;
    },
    heading: (_lines, i, line) => {
      this.flushParagraph();
      this.currentHeading = parseHeading(line);

      return i;
    },
    table: (_lines, i) => {
      this.flushParagraph();

      return i;
    },
    "list-item": (lines, i) => {
      this.flushParagraph();
      const itemStartLine = i + 1;
      const listItem = readListItemLines(lines, i);

      this.pushListItemStatement(listItem.combined, {
        line: itemStartLine,
        endLine: listItem.endIndex + 1,
      });

      return listItem.endIndex;
    },
    paragraph: (_lines, i, line) => {
      this.appendParagraphLine(line, i + 1);

      return i;
    },
  };

  /** Processes the line at index `i`; returns the index the outer loop should resume from (before its own `i++`). */
  processLine(lines: string[], i: number): number {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      this.flushParagraph();
      this.inFence = !this.inFence;

      return i;
    }

    if (this.inFence) {
      return i;
    }

    return this.actionHandlers[classifyStatementLine(line)](lines, i, line);
  }

  finish(): Statement[] {
    this.flushParagraph();

    return this.statements;
  }
}

/** The bold label a paragraph opens with, without its colon, or undefined when it opens with anything else. */
function paragraphLeadIn(paragraph: string): string | undefined {
  const label = /^\s*\*\*([^*]+)\*\*/.exec(paragraph)?.[1];

  return label?.replace(/:\s*$/, "").trim();
}

export function segmentStatements(content: string): Statement[] {
  return accumulated(content).finish();
}

/** Each statement's own first and last line, by ordinal: a sentence's lines within its paragraph, a list item's first line to its last continuation line. An edge relates exactly these lines of the document. */
export function statementLineSpans(content: string): LineSpanOf[] {
  const accumulator = accumulated(content);

  accumulator.finish();

  return accumulator.spans;
}

function accumulated(content: string): StatementAccumulator {
  const lines = content.split(/\r?\n/);
  const accumulator = new StatementAccumulator();

  for (let i = 0; i < lines.length; i++) {
    i = accumulator.processLine(lines, i);
  }

  return accumulator;
}

const SECTION_RULES: { match: RegExp; category: UntestableCategory }[] = [
  { match: /problem\s*statement/i, category: "background" },
  { match: /background/i, category: "background" },
  { match: /context\b/i, category: "background" },
  { match: /research/i, category: "background" },
  { match: /personas?/i, category: "background" },
  { match: /implementation\s*phases?/i, category: "background" },
  { match: /vision/i, category: "vision" },
  {
    match: /goals?\s*[&/]\s*non[-\s]?goals?|non[-\s]?goals?/i,
    category: "vision",
  },
  { match: /clarif/i, category: "clarification" },
  { match: /open\s*questions?/i, category: "open-question" },
  {
    match: /limitations?|known\s*gotchas?|out[-\s]?of[-\s]?scope/i,
    category: "limitation",
  },
  {
    match: /rationale|why\b|alternatives?\s*(considered)?|consequences/i,
    category: "rationale",
  },
  // Only a heading that is just Sources or References: "Context Sources" or "Source Files" can head requirements.
  {
    match:
      /^(?:\d+(?:\.\d+)*[.)]?\s+)?(?:sources?|references?)(?:\s*(?:and|&)\s*(?:sources?|references?))?\s*$/i,
    category: "background",
  },
];

/** Spec-kit's user-story lead-ins, matched against the label a statement's paragraph opens with, so every sentence of the paragraph follows it. */
const LEAD_IN_RULES: { match: RegExp; category: UntestableCategory }[] = [
  { match: /^why this priority$/i, category: "rationale" },
  { match: /^independent test$/i, category: "background" },
];

/** Content rules: Decision/See ADR/See spec always untestable (narrow anchors). */
const CONTENT_RULES: { match: RegExp; category: UntestableCategory }[] = [
  { match: /^\s*\*{0,2}\s*decision\s*\*{0,2}\s*[:—-]/i, category: "rationale" },
  {
    match: /^\s*\(?see\b[^.!?]*\b(adr|spec|section|fr|§)\b/i,
    category: "rationale",
  },
  // A statement that is only a bold label (`**Acceptance Scenarios:**`, `**Crash guard**`) heads the ones below it; bold that ends a sentence or names an RFC 2119 keyword is a requirement in bold, and stays.
  {
    match:
      /^\s*\*\*(?![^*]*\b(?:MUST|SHALL|SHOULD|MAY|REQUIRED)\b)[^*.!?]{1,80}\*\*\s*:?\s*$/,
    category: "background",
  },
];

/** Build intro ordinals (no heading or first heading). */
export function buildIntroOrdinals(statements: Statement[]): Set<number> {
  const ordinals = new Set<number>();
  const firstHeading = firstEnclosingHeading(statements);

  for (const s of statements) {
    if (s.enclosingHeading === null || s.enclosingHeading === firstHeading) {
      ordinals.add(s.ordinal);
    }
  }

  return ordinals;
}

function firstEnclosingHeading(statements: Statement[]): string | null {
  const withHeading = statements.find((s) => s.enclosingHeading !== null);

  return withHeading ? withHeading.enclosingHeading : null;
}

/** Section-heading heuristic: narrative sections → untestable; else → LLM. */
export function classifyByHeuristic(
  statement: Statement,
  introOrdinals: Set<number>,
): Classification {
  const category = introOrdinals.has(statement.ordinal)
    ? "intro"
    : ruleCategory(statement);

  return category
    ? { testability: "untestable", category, matchedBySection: true }
    : { testability: "testable", category: null, matchedBySection: false };
}

/** The first rule a statement falls under: its own text, then the label its paragraph opens with, then its section's heading. */
function ruleCategory({
  text,
  leadIn,
  enclosingHeading,
}: Statement): UntestableCategory | null {
  return (
    matchRuleCategory(CONTENT_RULES, text) ??
    (leadIn === undefined ? null : matchRuleCategory(LEAD_IN_RULES, leadIn)) ??
    (enclosingHeading
      ? matchRuleCategory(SECTION_RULES, enclosingHeading)
      : null)
  );
}

function matchRuleCategory(
  rules: { match: RegExp; category: UntestableCategory }[],
  text: string,
): UntestableCategory | null {
  const rule = rules.find(({ match }) => match.test(text));

  return rule ? rule.category : null;
}
