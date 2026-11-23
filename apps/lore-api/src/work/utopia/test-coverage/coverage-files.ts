// Which of a repo's paths the code backfill mirrors: the source files CI's code ingest sends (`isCodeSource` in apps/lore-code-trace/docs.go), or the files the `code` globs of `.lore/ingest.yml` match when it declares them.

import { parse as parseYaml } from "yaml";
import { matchesAnyGlob, parseIngestPatterns } from "@re-cinq/lore-shared";

const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];
const EXCLUDED_SUFFIXES = [".d.ts", ".min.js"];
const EXCLUDED_INFIXES = [".test.", ".spec."];
const EXCLUDED_DIRS = ["node_modules/", "dist/", "build/", "vendor/"];

export function codeFilesToMirror(
  tree: string[],
  manifest: string | null,
): string[] {
  const patterns = parseIngestPatterns(parseYaml(manifest ?? ""));
  const globs = "code" in patterns ? patterns.code : null;

  return tree.filter((path) =>
    globs ? matchesAnyGlob(path, globs) : isCodeSource(path),
  );
}

/** TypeScript and JavaScript source anywhere in the tree, but not a test, a type declaration or build output, which define nothing a caller reaches. */
function isCodeSource(path: string): boolean {
  const inDir = (dir: string) =>
    path.startsWith(dir) || path.includes(`/${dir}`);

  const excluded =
    EXCLUDED_SUFFIXES.some((suffix) => path.endsWith(suffix)) ||
    EXCLUDED_INFIXES.some((infix) => path.includes(infix)) ||
    EXCLUDED_DIRS.some(inDir);

  return (
    CODE_EXTENSIONS.some((extension) => path.endsWith(extension)) && !excluded
  );
}
