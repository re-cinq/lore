// The shipped agents: libs/shared/src/agent-defaults/*.md, copied beside dist by the build.

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ParsedAgentFile } from "@re-cinq/floor-pipeline";
import {
  readLoreAgentFile,
  rowOf,
} from "../../../domain/agent-defaults/agent-definition-row.js";
import type { ResolvedAgentDefinition } from "../../../domain/models/agent-definition.js";

const SHIPPED_DIR = fileURLToPath(
  new URL("../../../agent-defaults/", import.meta.url),
);

export function loadAgentDefaults(
  dir: string = SHIPPED_DIR,
): ResolvedAgentDefinition[] {
  return loadAgentDefaultFiles(dir).map(rowOf);
}

export function loadAgentDefaultFiles(
  dir: string = SHIPPED_DIR,
): ParsedAgentFile[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .map((file) =>
      readLoreAgentFile(
        basename(file, ".md"),
        readFileSync(join(dir, file), "utf-8"),
      ),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}
