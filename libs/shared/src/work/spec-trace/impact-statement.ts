/** The shape every impact lookup returns, plus rules for merging the same statement reached by more than one route; `evidence` records which route found it. */

import {
  parseCodeLinksInStatement,
  parseTestLinksInStatement,
  type SpecLinkRef,
} from "../../domain/spec-link-parser.js";
import { repoRelativeLinkTarget } from "../../domain/spec-trace/link-target-path.js";

/** How a statement was reached, strongest first — see {@link EVIDENCE_RANK}. */
export type Evidence =
  "statement-edit" | "coverage" | "file-coverage" | "test-link" | "file-link";

/** Merge precedence, strongest first: statement-edit (observed diff) > coverage (executed lines, by a test file that validates only this statement) > file-coverage (executed lines, by a test file that also validates other statements, so maybe not by this one's test) > test-link (confirmed span) > file-link (unchecked). */
const EVIDENCE_RANK: Record<Evidence, number> = {
  "statement-edit": 4,
  coverage: 3,
  "file-coverage": 2,
  "test-link": 1,
  "file-link": 0,
};

/** What the diff did to a statement's own text (doc-side lookup only); "changed" deliberately covers both edited and deleted, since the diff can't tell them apart. */
export type ChangeKind = "added" | "changed";

/** Minimal shape both {@link ImpactStatement} and `OrphanStatement` share, for {@link hasResolvedContent}. */
interface ResolvableFinding {
  specTitle?: string;
  specPath: string;
  statementText: string;
}

/** A statement with no resolvable spec or text is a broken graph edge (e.g. an orphan node a stale test anchor fabricated), not a finding — rendering it produced the blank table rows in #1077 and blank Checks-API annotations later on. */
export function hasResolvedContent(stmt: ResolvableFinding): boolean {
  return Boolean(stmt.specTitle || stmt.specPath || stmt.statementText);
}

/** A spec statement coupled to the diff, with the tests that cover it (selectors). */
export interface ImpactStatement {
  specPath: string;
  specTitle: string;
  section?: string;
  statementText: string;
  statementAnchor: string;
  tests: { file: string; name: string; line: number }[];
  changedFile: string;
  evidence: Evidence;
  changeKind?: ChangeKind;
  /** For a rewritten statement, the "after" text that replaced it; absent when deleted outright or nothing close enough was found. */
  rewrittenAs?: string;
  /** Whether this PR also touches a test validating the statement — the drift signal: statement moved, its tests didn't. */
  testsTouched?: boolean;
  /** True when this statement was reached via a reference hop rather than a direct diff overlap. */
  indirect?: boolean;
}

/** A statement's identity across the code and spec sides of the check: its spec and its text, which is what the spec itself says, whichever store answered. */
export function statementKey(specPath: string, text: string): string {
  return `${specPath}::${text.trim()}`;
}

/** The tests a statement's own `([validated by …])` links name, resolved against its spec as the projector resolves them, so a store that answers statements but no test lines still shows where each test is. */
export function linkedTests(
  specPath: string,
  text: string,
): ImpactStatement["tests"] {
  return linkedPaths(specPath, parseTestLinksInStatement(text)).map(
    ({ link, path }) => ({
      file: path,
      name: link.label,
      line: link.line ?? 0,
    }),
  );
}

/** The source files a statement's implementation links name, resolved as {@link linkedTests} resolves its tests. */
export function linkedCodeFiles(specPath: string, text: string): string[] {
  return linkedPaths(specPath, parseCodeLinksInStatement(text)).map(
    ({ path }) => path,
  );
}

function linkedPaths(
  specPath: string,
  links: SpecLinkRef[],
): Array<{ link: SpecLinkRef; path: string }> {
  return links.flatMap((link) => {
    const path = repoRelativeLinkTarget(specPath, link.path);

    return path === null ? [] : [{ link, path }];
  });
}

/** Unions statements from every coupling path by xid, merging test selectors and keeping the strongest evidence — one finding per statement. */
export function mergeStatements(
  raw: Array<ImpactStatement & { xid: string }>,
): ImpactStatement[] {
  const byXid = new Map<string, ImpactStatement & { xid: string }>();

  for (const stmt of raw.filter(hasResolvedContent)) {
    const existing = byXid.get(stmt.xid);

    if (!existing) {
      byXid.set(stmt.xid, { ...stmt, tests: [...stmt.tests] });
      continue;
    }

    if (EVIDENCE_RANK[stmt.evidence] > EVIDENCE_RANK[existing.evidence]) {
      existing.evidence = stmt.evidence;
      existing.changedFile = stmt.changedFile;
    }
    existing.changeKind ??= stmt.changeKind;
    addMissingTests(existing.tests, stmt.tests);
  }

  return [...byXid.values()].map(({ xid: _xid, ...rest }) => rest);
}

function addMissingTests(
  existingTests: ImpactStatement["tests"],
  incomingTests: ImpactStatement["tests"],
): void {
  for (const test of incomingTests) {
    const alreadyListed = existingTests.some(
      (t) => t.file === test.file && t.name === test.name,
    );

    if (!alreadyListed) {
      existingTests.push(test);
    }
  }
}
