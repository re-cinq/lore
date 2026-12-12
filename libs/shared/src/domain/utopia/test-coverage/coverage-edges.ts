// A test file's coverage as typed edges for Utopia's edge-set route (re-cinq/utopia RC-055): one set holds what one test file covers in one source file, keyed `test:<test file>><covered file>`. Which nodes the edges join is decided in edges/edge-assumptions.ts; this file builds the definition level, where a test `covers` a definition or a file and the file `defines` the definition.

import type { Fragment } from "../fragments.js";
import { setKeyPart, type Edge } from "../edges/edge-sets.js";

export {
  EDGE_LIMITS,
  edgeSetOf,
  edgeSetRequest,
  edgeSetRevision,
  type Edge,
  type Edge as CoverageEdge,
  type EdgeEnd,
  type EdgeLimits,
  type EdgeLines,
  type EdgeSet,
  type EdgeSetOutcome,
  type EdgeSetPlan,
  type EdgeSetRequest,
} from "../edges/edge-sets.js";

/** The set key of what one test file covers in one source file. The test file comes first, so a test file's sets share its `test:<path>` prefix. */
export function edgeSetKey(testPath: string, coveredPath: string): string {
  return `test:${setKeyPart(testPath)}>${setKeyPart(coveredPath)}`;
}

/** The relations of the fragments between two named entities, each end's class taken from the fragments' entities. A relation whose end the fragments do not type is left out. */
export function edgesOfFragments(fragments: readonly Fragment[]): Edge[] {
  const kinds = kindsOf(fragments);

  return fragments
    .flatMap((fragment) => fragment.s)
    .flatMap(([, subject, predicate, object]) => {
      const subjectKind = kinds.get(subject);
      const objectKind = object === null ? undefined : kinds.get(object);

      return object !== null && subjectKind && objectKind
        ? [
            {
              subject: { name: subject, kind: subjectKind },
              predicate,
              object: { name: object, kind: objectKind },
            },
          ]
        : [];
    });
}

/** Each named entity's class, the first fragment that types it winning. */
function kindsOf(fragments: readonly Fragment[]): Map<string, string> {
  const kinds = new Map<string, string>();

  fragments
    .flatMap((fragment) => fragment.e)
    .forEach(([name, kind]) => kinds.set(name, kinds.get(name) ?? kind));

  return kinds;
}
