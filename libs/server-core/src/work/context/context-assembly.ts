// Context assembly is single-sourced in @re-cinq/lore-shared (project/knowledge/context-assembly); re-exported here for back-compat with this module's existing importers (index, routes/context).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadTemplates } from "@re-cinq/lore-shared/project/knowledge/context-assembly.js";

export {
  assembleContext,
  loadTemplates,
  type FetchStatus,
  type FetchResult,
  type TraceSection,
  type AssemblyTrace,
  type AssembledResult,
} from "@re-cinq/lore-shared/project/knowledge/context-assembly.js";

// Loads the YAML templates shipped with server-core; both the local adapter and the remote API call this at boot rather than computing an app-relative path.
export function loadDefaultTemplates(): void {
  loadTemplates(defaultTemplatesDir(import.meta.dirname));
}

// The adapter's npm bundle ships them as `templates` beside its one file; from this package's src/ and dist/ they are `libs/server-core/templates`, three folders up.
export function defaultTemplatesDir(moduleDir: string): string {
  const besideBundle = join(moduleDir, "templates");

  return existsSync(besideBundle)
    ? besideBundle
    : join(moduleDir, "..", "..", "..", "templates");
}
