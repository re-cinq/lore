/** Which repo files each ingest kind covers: the kind registry and `selectIngestFiles`, which the Utopia docs mirror uses to pick the specs and ADRs it mirrors. */

import { matchesAnyGlob } from "./ingest-patterns.js";

/** Kind of artifact to ingest. Extensible — driven by {@link INGEST_KINDS}. */
export type IngestKind = string;

/** One kind's files: the path prefixes and extensions that select them. */
export interface IngestKindDef {
  prefixes: string[];
  /** File extensions this kind selects; defaults to [".md"] when absent. */
  extensions?: string[];
}

/** The seed kind registry — specs and adrs are markdown; code is TypeScript/JavaScript source. */
export const INGEST_KINDS: Record<string, IngestKindDef> = {
  specs: { prefixes: ["specs/", ".specify/"] },
  adrs: { prefixes: ["adrs/"] },
  code: {
    prefixes: ["src/", "lib/", "libs/", "apps/", "packages/"],
    extensions: [".ts", ".js", ".tsx", ".jsx"],
  },
};

/** How an ingest narrows the tree: `glob` is a substring filter, `patterns` (from `.lore/ingest.yml`) REPLACE the kind's built-in prefix/`.md` defaults. */
export interface IngestScope {
  glob?: string;
  patterns?: string[];
}

/** Files of `kind` in the tree, optionally narrowed by `glob`; `patterns` (from `.lore/ingest.yml`) REPLACES the built-in prefix/`.md` defaults when given. */
export function selectIngestFiles(
  tree: string[],
  kind: IngestKind,
  { glob, patterns }: IngestScope = {},
  registry: Record<string, IngestKindDef> = INGEST_KINDS,
): string[] {
  if (patterns && patterns.length > 0) {
    return filesMatchingPatterns(tree, patterns, glob);
  }
  const def = registry[kind];

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- kind is a caller-controlled string; registry[kind] is undefined for an unknown kind
  if (!def) {
    return [];
  }

  return filesUnderKindPrefixes(tree, def, glob);
}

/** Tree paths matching the repo's explicit `.lore/ingest.yml` patterns, further narrowed by the substring `glob`. */
function filesMatchingPatterns(
  tree: string[],
  patterns: string[],
  glob?: string,
): string[] {
  return tree.filter(
    (path) => matchesAnyGlob(path, patterns) && (!glob || path.includes(glob)),
  );
}

/** Tree paths under the kind's built-in prefixes with matching extensions, further narrowed by the substring `glob`. */
function filesUnderKindPrefixes(
  tree: string[],
  def: IngestKindDef,
  glob?: string,
): string[] {
  const exts = def.extensions ?? [".md"];

  return tree.filter(
    (path) =>
      exts.some((ext) => path.endsWith(ext)) &&
      def.prefixes.some((prefix) => path.startsWith(prefix)) &&
      (!glob || path.includes(glob)),
  );
}
