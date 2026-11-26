/** Doc-side coupling direction: segments the spec as the default branch holds it and as the PR leaves it, and diffs the two by content identity (text hash), independent of line position, baseline or graph. */

import { createHash } from "node:crypto";
import { segmentStatements } from "../../domain/spec-segment.js";
import { isAcceptanceCriteriaHeading } from "./project-spec-file.js";
import type { TracePort } from "../../outbound/project/trace/trace-port.js";
import {
  linkedTests,
  statementKey,
  type ImpactStatement,
} from "./impact-statement.js";
import { pairRewrites } from "./statement-pairing.js";
import { withStoredTests, type CoupledStatement } from "./impact-coupled.js";

/** A statement of the spec as the default branch holds it, with the tests its own links say validate it. */
export interface BaseStatement {
  xid: string;
  textHash: string;
  text: string;
  specTitle: string;
  section?: string;
  tests: { file: string; name: string; line: number }[];
}

export interface StatementDelta {
  /** On the default branch, its text no longer present in the file: edited or deleted. */
  changed: BaseStatement[];
  /** Present in the file, absent from the default branch; carried as text to enable diffing. */
  addedTexts: string[];
}

export interface SpecFileImpact {
  statements: Array<ImpactStatement & { xid: string }>;
  added: number;
  changedWithoutTests: number;
}

/** The spec at `specPath` as the PR leaves it (`content`) against the same spec as the default branch holds it, read whole from the trace port: a spec the store never held reads as empty, so every statement in it counts as added. `coupled` are the repo's statements as the store links them, which name each one's id and the tests anchored to it from the test side. */
export async function specFileImpact(
  trace: TracePort,
  repo: string,
  doc: { path: string; content: string },
  coupled: CoupledStatement[],
): Promise<SpecFileImpact> {
  const base = (await trace.source(repo, doc.path)) ?? "";
  const known = baseStatements(doc.path, base, coupled);
  const delta = diffStatements(doc.content, known);
  const validated = delta.changed.filter((stmt) => stmt.tests.length);
  const rewrites = rewritesFor(validated, delta.addedTexts);

  return {
    added: delta.addedTexts.length,
    // A changed statement with NO tests is counted, not listed: there is nothing to warn about breaking, but the count is what says the spec is drifting away from its coverage.
    changedWithoutTests: delta.changed.length - validated.length,
    statements: validated.map((stmt) =>
      impactOf(stmt, doc.path, rewrites.get(stmt.text) ?? undefined),
    ),
  };
}

/** The statements of a spec's markdown as the projector segments it — acceptance criteria are not statements — each with the title of its spec and its tests: the ones its links name, and those the store links it to. A statement takes the store's id when the store links it: one of several identical ones by the ordinal the store gives it (see {@link storedMatcher}). */
export function baseStatements(
  specPath: string,
  markdown: string,
  coupled: CoupledStatement[] = [],
): BaseStatement[] {
  const specTitle = titleOf(markdown);
  const segments = statementSegments(markdown);
  const matchOf = storedMatcher(specPath, segments, coupled);

  return segments.map((segment) => {
    const { key, testFiles } = matchOf(segment);

    return {
      xid: key,
      textHash: sha256(segment.text),
      text: segment.text,
      specTitle,
      section: segment.enclosingHeading ?? undefined,
      tests: withStoredTests(linkedTests(specPath, segment.text), testFiles),
    };
  });
}

type Segment = ReturnType<typeof statementSegments>[number];

interface StoredMatch {
  key: string;
  testFiles: Iterable<string>;
}

/** Each call names the next segment: the store's statement for it, or a key of its own and no stored tests when the store does not link it. Of identical texts, a stored statement goes to the segment at its own ordinal when every stored one of that text names an ordinal the text stands at, so only the occurrence a test links gets its tests; otherwise the n-th stored by ordinal goes to the n-th occurrence. */
function storedMatcher(
  specPath: string,
  segments: Segment[],
  coupled: CoupledStatement[],
) {
  const stored = storedByText(specPath, coupled);
  const placed = placedByOrdinal(segments, stored);
  const seen = new Map<string, number>();

  return (segment: Segment): StoredMatch => {
    const text = segment.text.trim();
    const nth = seen.get(text) ?? 0;

    seen.set(text, nth + 1);
    const match = placed.has(text)
      ? placed.get(text)?.get(segment.ordinal)
      : stored.get(text)?.[nth];

    return match ?? { key: occurrenceKey(specPath, text, nth), testFiles: [] };
  };
}

/** For each text whose stored statements all stand at an ordinal the text has in the markdown, those statements by ordinal. */
function placedByOrdinal(
  segments: Segment[],
  stored: Map<string, CoupledStatement[]>,
): Map<string, Map<number, CoupledStatement>> {
  const placed = new Map<string, Map<number, CoupledStatement>>();
  const ordinalsByText = ordinalsOfTexts(segments);

  for (const [text, same] of stored) {
    const ordinals = ordinalsByText.get(text) ?? new Set<number>();

    if (same.every((stmt) => ordinals.has(ordinalOf(stmt)))) {
      placed.set(text, new Map(same.map((stmt) => [ordinalOf(stmt), stmt])));
    }
  }

  return placed;
}

/** The ordinals each text stands at in the markdown, read in one pass. */
function ordinalsOfTexts(segments: Segment[]): Map<string, Set<number>> {
  const byText = new Map<string, Set<number>>();

  for (const segment of segments) {
    const text = segment.text.trim();

    byText.set(text, (byText.get(text) ?? new Set()).add(segment.ordinal));
  }

  return byText;
}

/** The spec's linked statements by text, identical ones in the order of their ordinals. */
function storedByText(
  specPath: string,
  coupled: CoupledStatement[],
): Map<string, CoupledStatement[]> {
  const byText = new Map<string, CoupledStatement[]>();

  for (const stmt of coupled.filter((s) => s.specPath === specPath)) {
    byText.set(stmt.text.trim(), [
      ...(byText.get(stmt.text.trim()) ?? []),
      stmt,
    ]);
  }

  for (const same of byText.values()) {
    same.sort((a, b) => ordinalOf(a) - ordinalOf(b));
  }

  return byText;
}

/** The ordinal the store gives beside the id, as Utopia's statements carry it; else the one Dgraph's xid ends with, `repo|spec|3`. */
function ordinalOf(stmt: CoupledStatement): number {
  return stmt.ordinal ?? Number(/(\d+)$/.exec(stmt.key)?.[1] ?? 0);
}

function occurrenceKey(specPath: string, text: string, nth: number): string {
  const key = statementKey(specPath, text);

  return nth === 0 ? key : `${key}#${nth}`;
}

function statementSegments(markdown: string) {
  return segmentStatements(markdown).filter(
    (segment) => !isAcceptanceCriteriaHeading(segment.enclosingHeading),
  );
}

/** The spec's first H1, as the projector titles it. */
function titleOf(markdown: string): string {
  return markdown.match(/^#\s+(.+?)\s*$/m)?.[1] ?? "";
}

/** Diffs a spec's head content against its statements on the default branch; filters ACs like the projector. */
export function diffStatements(
  content: string,
  known: BaseStatement[],
): StatementDelta {
  const headStatements = statementSegments(content);
  const headByHash = new Map(
    headStatements.map((segment) => [sha256(segment.text), segment.text]),
  );
  const knownHashes = new Set(known.map((s) => s.textHash));

  return {
    changed: known.filter((s) => !headByHash.has(s.textHash)),
    addedTexts: [...headByHash]
      .filter(([hash]) => !knownHashes.has(hash))
      .map(([, text]) => text),
  };
}

/** Recover rewrites to show before/after instead of non-existent text. */
function rewritesFor(
  validated: BaseStatement[],
  addedTexts: string[],
): Map<string, string | null> {
  return pairRewrites(
    validated.map((stmt) => stmt.text),
    addedTexts,
  );
}

/** One changed statement as the impact report shows it. `rewrittenAs` carries the text that REPLACED it where a rewrite could be paired — showing "this statement is gone" beside an unrelated new one reads as a deletion, which is not what happened. */
function impactOf(
  stmt: BaseStatement,
  specPath: string,
  rewrittenAs: string | undefined,
): ImpactStatement & { xid: string } {
  return {
    xid: stmt.xid,
    specPath,
    specTitle: stmt.specTitle,
    section: stmt.section,
    statementText: stmt.text,
    statementAnchor: specPath,
    tests: stmt.tests,
    changedFile: specPath,
    evidence: "statement-edit" as const,
    changeKind: "changed" as const,
    rewrittenAs,
  };
}

/** Hex sha256 — must stay identical to the projector's, or every statement reads as changed. */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
