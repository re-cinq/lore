// One spec's statements as Dgraph's `/trace/document` reports them beside the same statements read from Utopia: how many there are, which lack a test, which tests each links, and which a failed test violates. This is the checkpoint ADR-052's amendment sets before Dgraph is deleted (re-cinq/lore#5071).

import type {
  TraceDocument,
  TraceLinkRef,
} from "../spec-trace/assemble-trace-document.js";
import { attributeTextOf, type EntityFact } from "./read-shapes.js";

/** One statement as either store holds it; a test is `<path>::<title>`, lower-cased with its whitespace runs folded, as Utopia keys names. */
export interface StatementTrace {
  ordinal: number;
  tests: string[];
  violated: boolean;
}

export interface SpecTrace {
  statements: StatementTrace[];
  /** The ordinals the store reports as lacking a test. */
  untested: number[];
}

export interface DgraphSpecTrace extends SpecTrace {
  /** The ordinals Dgraph marks untestable, which it neither counts as tested nor as untested. */
  narrative: number[];
}

export interface OrdinalDiff {
  dgraph: number[];
  utopia: number[];
  onlyDgraph: number[];
  onlyUtopia: number[];
}

export interface LinkDiff {
  ordinal: number;
  onlyDgraph: string[];
  onlyUtopia: string[];
}

export interface SpecComparison {
  path: string;
  statements: OrdinalDiff;
  untested: OrdinalDiff;
  /** Statements only Utopia lists as lacking a test that Dgraph marks narrative: Utopia holds no testability yet (re-cinq/lore#5077). */
  narrativeInUtopia: number[];
  links: LinkDiff[];
  violated: OrdinalDiff;
  /** True when every count, list and link agrees once the narrative statements are set aside. */
  matches: boolean;
}

export function testKey(path: string, title: string): string {
  return `${path}::${title}`.toLowerCase().replace(/\s+/g, " ").trim();
}

/** A Utopia Test entity is named `<owner/repo>:<path>::<title>`; its repo prefix is dropped in any case, as Utopia names the repo as Lore holds it, which the comparison's repo may spell otherwise, and the rest is keyed as {@link testKey} keys a test. */
export function testKeyOfEntity(repo: string, name: string): string {
  const prefix = `${repo}:`;
  const local = name.toLowerCase().startsWith(prefix.toLowerCase())
    ? name.slice(prefix.length)
    : name;

  return local.toLowerCase().replace(/\s+/g, " ").trim();
}

/** A statement's ordinal, the `ordinal` attribute among its entity's live facts, the newest when an earlier push's still stands; null when none does, as for an entity whose statement left the document or was renamed, whose facts its item's next push closed. */
export function statementOrdinalOf(
  facts: readonly EntityFact[],
): number | null {
  const ordinals = facts
    .filter((fact) => fact.direction === "out" && fact.predicate === "ordinal")
    .map((fact) => ({
      at: fact.recordedAt,
      ordinal: Number(attributeTextOf(fact.value) ?? Number.NaN),
    }))
    .filter(({ ordinal }) => Number.isInteger(ordinal))
    .sort((left, right) => right.at.localeCompare(left.at));

  return ordinals.at(0)?.ordinal ?? null;
}

/** The one rule a read that lists Statement entities counts a statement by: the ordinal its own `stmt:` item gives it, read from the facts of that item's live document; null when the item reads back as no live document. Utopia keeps a tombstoned item's entity typed, its `known_as` name outliving the sweep, every fact standing on the missing item until the sweep runs, and a test item's `validated_by` on it from a live test file. */
export function statedOrdinalOf(
  facts: readonly EntityFact[],
  liveItem: string | null,
): number | null {
  return liveItem === null
    ? null
    : statementOrdinalOf(
        facts.filter((fact) => fact.documentIds.includes(liveItem)),
      );
}

export function dgraphSpecTrace(document: TraceDocument): DgraphSpecTrace {
  const { statements } = document;
  const ordinalsIn = (state: string) =>
    statements
      .filter((statement) => statement.state === state)
      .map((statement) => statement.ordinal);

  return {
    statements: statements.map((statement) => ({
      ordinal: statement.ordinal,
      tests: testKeysOf(statement.links),
      violated: statement.violated === true,
    })),
    untested: ordinalsIn("untested"),
    narrative: ordinalsIn("narrative"),
  };
}

function testKeysOf(links: TraceLinkRef[]): string[] {
  return links
    .filter((link) => link.kind === "test")
    .map((link) => testKey(link.path ?? link.label, link.detail ?? ""));
}

export function compareSpec(
  path: string,
  dgraph: DgraphSpecTrace,
  utopia: SpecTrace,
): SpecComparison {
  const untested = ordinalDiff(dgraph.untested, utopia.untested);
  const narrative = new Set(dgraph.narrative);
  const narrativeInUtopia = untested.onlyUtopia.filter((n) => narrative.has(n));
  const comparison = {
    path,
    statements: ordinalDiff(ordinalsOf(dgraph), ordinalsOf(utopia)),
    untested,
    narrativeInUtopia,
    links: linkDiffs(dgraph.statements, utopia.statements),
    violated: ordinalDiff(violatedOf(dgraph), violatedOf(utopia)),
  };

  return { ...comparison, matches: agrees(comparison) };
}

function ordinalsOf(trace: SpecTrace): number[] {
  return trace.statements.map((statement) => statement.ordinal);
}

function violatedOf({ statements }: SpecTrace): number[] {
  return statements
    .filter((statement) => statement.violated)
    .map((statement) => statement.ordinal);
}

function ordinalDiff(dgraph: number[], utopia: number[]): OrdinalDiff {
  const sorted = (ordinals: number[]) =>
    [...new Set(ordinals)].sort((a, b) => a - b);

  return {
    dgraph: sorted(dgraph),
    utopia: sorted(utopia),
    onlyDgraph: sorted(dgraph.filter((n) => !utopia.includes(n))),
    onlyUtopia: sorted(utopia.filter((n) => !dgraph.includes(n))),
  };
}

function linkDiffs(
  dgraph: StatementTrace[],
  utopia: StatementTrace[],
): LinkDiff[] {
  const utopiaTests = new Map(utopia.map((s) => [s.ordinal, s.tests]));

  return dgraph
    .filter((statement) => utopiaTests.has(statement.ordinal))
    .map(({ ordinal, tests }) => {
      const held = utopiaTests.get(ordinal) ?? [];

      return {
        ordinal,
        onlyDgraph: tests.filter((t) => !held.includes(t)).sort(),
        onlyUtopia: held.filter((t) => !tests.includes(t)).sort(),
      };
    })
    .filter((diff) => diff.onlyDgraph.length + diff.onlyUtopia.length > 0);
}

function agrees(comparison: Omit<SpecComparison, "matches">): boolean {
  const { statements, untested, violated, narrativeInUtopia } = comparison;
  const differing = [
    statements.onlyDgraph,
    statements.onlyUtopia,
    untested.onlyDgraph,
    untested.onlyUtopia.filter((n) => !narrativeInUtopia.includes(n)),
    violated.onlyDgraph,
    violated.onlyUtopia,
  ];

  return (
    differing.every((ordinals) => ordinals.length === 0) &&
    comparison.links.length === 0
  );
}
