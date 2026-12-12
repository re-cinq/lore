// A `code:` or `test:` item of the `test-coverage` source read back as Utopia keeps its newest version: the item's JSON body, the entities and statements of domain/utopia/statements.ts. The trace reads take their lines from here rather than from the entities' facts, since the lines of an earlier version stay on an entity unconfirmed (FR9.10).

import type { Entity, Statement } from "../statements.js";
import type { CodeSpan } from "../../code-span.js";
import { parseRangesValue } from "./test-lines.js";

/** The entities and statements one stored item lists. */
export interface StoredTuple {
  e: Entity[];
  s: Statement[];
}

/** A definition a `code:` item says its file defines, with the hash of its declaration line when it has one. */
export interface StoredDefinition extends CodeSpan {
  anchorHash: string | null;
}

/** What one test's `.lines` item says: its first and last line when the runner knew them, and its `ranges` values. */
export function isTestLinesId(id: string): boolean {
  return /\.lines(\.\d+)?$/.test(id);
}

export interface StoredTestLines {
  test: string;
  start: number | null;
  end: number | null;
  ranges: string[];
}

/** The body, or null when it is no item of that shape. */
export function parseStoredTuple(content: string): StoredTuple | null {
  try {
    const parsed: Partial<StoredTuple> = JSON.parse(content);

    return Array.isArray(parsed.e) && Array.isArray(parsed.s)
      ? { e: parsed.e, s: parsed.s }
      : null;
  } catch {
    return null;
  }
}

/** The definitions the item's file `defines` that carry their lines: a definition only named, as a callee in another file, carries none. */
export function storedDefinitions(tuple: StoredTuple): StoredDefinition[] {
  const defined = new Set(objectsOf(tuple, "defines"));

  return namesOfKind(tuple, "CodeDefinition").flatMap((name) => {
    const symbol = valueOf(tuple, name, "symbol");
    const start = numberOf(tuple, name, "line_start");
    const end = numberOf(tuple, name, "line_end");

    return defined.has(name) && symbol !== null && start !== null
      ? [
          {
            symbol,
            start,
            end: end ?? start,
            anchorHash: anchorOf(tuple, name),
          },
        ]
      : [];
  });
}

/** Each Test of a `.lines` item with the lines it stands on and the ranges it ran. */
export function storedTestLines(tuple: StoredTuple): StoredTestLines[] {
  return namesOfKind(tuple, "Test").map((test) => ({
    test,
    start: numberOf(tuple, test, "line_start"),
    end: numberOf(tuple, test, "line_end"),
    ranges: valuesOf(tuple, test, "ranges"),
  }));
}

/** One test's `ranges` values that name one file. */
export interface StoredTestRanges {
  test: string;
  ranges: string[];
}

/** The `ranges` values naming `path` of each Test of a `.lines` item that `wanted` keeps; the other tests' values are never read. */
export function storedTestRanges(
  tuple: StoredTuple,
  wanted: (test: string) => boolean,
  path: string,
): StoredTestRanges[] {
  return namesOfKind(tuple, "Test")
    .filter(wanted)
    .map((test) => ({
      test,
      ranges: rangesNaming(valuesOf(tuple, test, "ranges"), path),
    }));
}

/** The `ranges` values that name `path`: a value is decoded only when its text starts with the path. */
export function rangesNaming(
  values: readonly string[],
  path: string,
): string[] {
  return values.filter(
    (value) =>
      (value.startsWith(`${path}:`) || value.startsWith(`${path}#`)) &&
      parseRangesValue(value)?.path === path,
  );
}

/** The statements each Test of a `test:` item is `validated_by` or `violated_by`, as `[test, statement]` pairs in the item's order. */
export function storedTestStatements(tuple: StoredTuple): [string, string][] {
  return tuple.s.flatMap((row) =>
    (row[2] === "validated_by" || row[2] === "violated_by") && row[3] !== null
      ? [[row[3], row[1]] as [string, string]]
      : [],
  );
}

/** The tests the item names, each once. */
export function storedTestNames(tuple: StoredTuple): string[] {
  return namesOfKind(tuple, "Test");
}

/** The `[subject, object]` pairs of one relation the item states, such as what each definition `references`. */
export function storedRelations(
  tuple: StoredTuple,
  phrase: string,
): [string, string][] {
  return tuple.s.flatMap((row) =>
    row[2] === phrase && row[3] !== null
      ? [[row[1], row[3]] as [string, string]]
      : [],
  );
}

function namesOfKind(tuple: StoredTuple, kind: string): string[] {
  const names = tuple.e.flatMap(([name, entityKind]) =>
    entityKind === kind ? [name] : [],
  );

  return [...new Set(names)];
}

function objectsOf(tuple: StoredTuple, phrase: string): string[] {
  return tuple.s.flatMap((row) =>
    row[2] === phrase && row[3] !== null ? [row[3]] : [],
  );
}

function valuesOf(tuple: StoredTuple, name: string, key: string): string[] {
  return tuple.s.flatMap((row) =>
    row[1] === name && row[2] === key && row[4] !== null ? [row[4]] : [],
  );
}

function valueOf(tuple: StoredTuple, name: string, key: string): string | null {
  return valuesOf(tuple, name, key).at(0) ?? null;
}

function numberOf(
  tuple: StoredTuple,
  name: string,
  key: string,
): number | null {
  const value = Number(valueOf(tuple, name, key) ?? Number.NaN);

  return Number.isInteger(value) ? value : null;
}

function anchorOf(tuple: StoredTuple, name: string): string | null {
  return valueOf(tuple, name, "anchor_hash");
}
