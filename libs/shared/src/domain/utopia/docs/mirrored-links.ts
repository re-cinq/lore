// The links of one statement as the graph's document read gives them, derived from what the mirror holds: the statement's words for its test, code and ADR links, and the default branch's test report for the tests that anchor it.

import {
  parseCodeLinksInStatement,
  parseTestLinksInStatement,
  type SpecLinkRef,
} from "../../spec-link-parser.js";
import { adrNumberFromPath, parseAdrRefs } from "../../spec-trace/adr-refs.js";
import { repoRelativeLinkTarget } from "../../spec-trace/link-target-path.js";
import { parseSpecAnchors } from "../../spec-trace/spec-anchor.js";
import {
  basename,
  type TraceLinkRef,
} from "../../spec-trace/assemble-trace-document.js";
import type { TestDescriptor } from "../../test-report.js";
import { resolveAnchorAmong } from "../../spec-trace/resolve-anchor-line.js";
import { segmentStatements } from "../../spec-segment.js";
import type { StoredDefinition } from "../test-coverage/stored-items.js";

/** The definitions of each linked source file as the mirror holds them at the default branch's head, by repo path. */
export type LinkedDefinitions = ReadonlyMap<
  string,
  readonly LinkedDefinition[]
>;

type LinkedDefinition = Pick<StoredDefinition, "anchorHash" | "start">;

/** A run of the default branch's tests as `pipeline.test_reports` keeps it: the descriptors and whether each passed, by descriptor id. */
export interface ReportedRun {
  tests: TestDescriptor[];
  outcomes: Readonly<Record<string, boolean>>;
}

/** The tests a report anchors to one statement, and whether any of them failed. */
export interface AnchoredTests {
  files: string[];
  violated: boolean;
}

/** The test links of a statement's text, then the files of the tests the report anchors to it, one link per test file as the graph's file-scoped test node gives them. */
export function testLinksOf(
  path: string,
  text: string,
  anchored: AnchoredTests | undefined,
): TraceLinkRef[] {
  const written = resolved(path, parseTestLinksInStatement(text));
  const files = [...new Map(written.map((link) => [link.path, link])).values()];
  const linked = new Set(files.map((link) => link.path));
  const reported = (anchored?.files ?? []).filter((file) => !linked.has(file));

  return [
    ...files.map((link) => testLink(link.path, link.line, link.label)),
    ...[...new Set(reported)].map((file) => testLink(file, null, null)),
  ];
}

function testLink(
  path: string,
  line: number | null,
  name: string | null,
): TraceLinkRef {
  return {
    kind: "test",
    label: basename(path),
    path,
    ...(line === null ? {} : { line }),
    ...(name === null ? {} : { detail: name }),
  };
}

/** The code links of a statement's text, one per cited line: the graph keys a cited line by its hash, else its line, else its label. A hashed link reads at the line of the linked file's definition whose declaration carries its hash, nearest the line it was written with, as the graph's projection reads it from the file; a link whose hash no definition carries keeps its written line. */
export function codeLinksOf(
  path: string,
  text: string,
  definitions: LinkedDefinitions = new Map(),
): TraceLinkRef[] {
  const cited = new Map(
    resolved(path, parseCodeLinksInStatement(text)).map((link) => [
      `${link.path}|${link.hash ?? link.line ?? link.label}`,
      link,
    ]),
  );

  return [...cited.values()].map((link) =>
    codeLinkAt(link, currentLine(link, definitions.get(link.path) ?? [])),
  );
}

function codeLinkAt(link: SpecLinkRef, line: number | null): TraceLinkRef {
  return {
    kind: "code",
    label: basename(link.path),
    path: link.path,
    ...(line === null ? {} : { line }),
  };
}

function currentLine(
  link: SpecLinkRef,
  definitions: readonly LinkedDefinition[],
): number | null {
  const carrying = definitions
    .filter((definition) => definition.anchorHash === link.hash)
    .map((definition) => definition.start);

  return link.hash === null ? link.line : resolveAnchorAmong(link, carrying);
}

/** The source files a document's hashed code links cite, once each: the files whose definitions move those links to their current lines. */
export function hashedCodeLinkPaths(path: string, file: string): string[] {
  const links = segmentStatements(file).flatMap((segment) =>
    resolved(path, parseCodeLinksInStatement(segment.text)),
  );

  return [
    ...new Set(links.filter((link) => link.hash !== null).map((l) => l.path)),
  ];
}

/** An `ADR-N` the text names is decided_by the ADR document numbered N, when the base holds one. */
export function adrLinksOf(
  text: string,
  adrPaths: readonly string[],
): TraceLinkRef[] {
  const byNumber = new Map(
    adrPaths.map((adrPath) => [adrNumberFromPath(adrPath), adrPath]),
  );

  return parseAdrRefs(text).flatMap((number) => {
    const adrPath = byNumber.get(number);

    return adrPath === undefined
      ? []
      : [{ kind: "adr" as const, label: `ADR-${number}`, path: adrPath }];
  });
}

/** The tests of a run that anchor each statement ordinal of `path`: their files, and whether one failed. */
export function anchoredTestsOf(
  path: string,
  run: ReportedRun | undefined,
): Map<number, AnchoredTests> {
  const byOrdinal = new Map<number, AnchoredTests>();

  for (const { ordinal, file, failed } of anchorsOn(path, run)) {
    const held = byOrdinal.get(ordinal) ?? { files: [], violated: false };

    byOrdinal.set(ordinal, {
      files: [...held.files, file],
      violated: held.violated || failed,
    });
  }

  return byOrdinal;
}

/** One row per test and statement of `path` it anchors. */
function anchorsOn(
  path: string,
  run: ReportedRun | undefined,
): Array<{ ordinal: number; file: string; failed: boolean }> {
  return (run?.tests ?? []).flatMap((test) =>
    parseSpecAnchors(test.spec)
      .filter((anchor) => anchor.specPath === path)
      .map((anchor) => ({
        ordinal: anchor.ordinal,
        file: test.file,
        failed: run?.outcomes[test.id] === false,
      })),
  );
}

/** The links whose targets resolve to a repo-relative path, as the graph's projection keeps them. */
function resolved(path: string, links: SpecLinkRef[]): SpecLinkRef[] {
  return links.flatMap((link) => {
    const target = repoRelativeLinkTarget(path, link.path);

    return target === null ? [] : [{ ...link, path: target }];
  });
}
