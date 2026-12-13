// Which tests of a test file a coverage read means, for the reads that follow coverage as edges: the tests whose own `covers` edges met what was asked, by the reference each edge's test end carries (domain/utopia/edges/edge-refs.ts), or the whole file when an edge carries none.

import {
  testIdentity,
  testRefOf,
} from "../../../domain/utopia/edges/edge-refs.js";

/** The references of the tests meant, each in the form a test is identified by (`testIdentity`); null means every test of the file, as an edge written without a reference names none. */
export type CoveringTests = ReadonlySet<string> | null;

/** A test file whose covered ranges met a span, and the tests of it that ran them. */
export interface CoveringFile {
  testFile: string;
  tests: CoveringTests;
}

/** The tests the references name; the whole file as soon as one edge has none. */
export function coveringTestsOf(
  refs: ReadonlyArray<string | undefined>,
): CoveringTests {
  const named = refs.flatMap((ref) => (ref === undefined ? [] : [ref]));

  return named.length === refs.length ? new Set(named.map(testIdentity)) : null;
}

/** Whether a test end's reference is one of the tests meant; an end without a reference belongs to its whole file, so it always is. */
export function isCoveringRef(
  tests: CoveringTests,
  ref: string | undefined,
): boolean {
  return tests === null || ref === undefined || tests.has(testIdentity(ref));
}

/** Whether a test, by the name its items give it, is one of the tests meant: its reference is that name as a writer writes it. */
export function isCoveringTest(tests: CoveringTests, name: string): boolean {
  return tests === null || tests.has(testIdentity(testRefOf(name)));
}
