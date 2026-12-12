// One shipped agent, `<name>.md`, read by floor's agent-file reader (floor-pipeline): Lore's two host keys beside the floor's settings, and the org-default row Lore stores.

import { readAgentFile, type ParsedAgentFile } from "@re-cinq/floor-pipeline";
import { z } from "zod";
import {
  CatalogConfigSchema,
  type ResolvedAgentDefinition,
} from "../models/agent-definition.js";

/** The frontmatter keys Lore owns in an agent file: floor accepts them and leaves them out of the agent's settings. */
export const LORE_HOST_KEYS = ["execution_mode", "review_required"] as const;

const HostKeysSchema = z
  .object({
    execution_mode: z.string().optional(),
    review_required: z.boolean().optional(),
  })
  .strict();

export function readLoreAgentFile(name: string, text: string): ParsedAgentFile {
  return readAgentFile(name, text, LORE_HOST_KEYS);
}

export function parseAgentDefaultFile(
  name: string,
  text: string,
): ResolvedAgentDefinition {
  return rowOf(readLoreAgentFile(name, text));
}

export function rowOf(file: ParsedAgentFile): ResolvedAgentDefinition {
  const { frontmatter } = file;
  const host = hostKeysOf(file);

  return {
    name: file.name,
    ...runSettingsOf(frontmatter),
    config: catalogConfigOf(frontmatter.config),
    prompt: file.prompt,
    execution_mode: host.execution_mode ?? "claude-code",
    review_required: host.review_required ?? false,
    project_id: null,
  };
}

function runSettingsOf(frontmatter: ParsedAgentFile["frontmatter"]) {
  return {
    model: frontmatter.model ?? null,
    model_fallback: frontmatter.model_fallback ?? null,
    timeout_minutes: frontmatter.timeout_minutes ?? null,
    image: frontmatter.image ?? null,
  };
}

function hostKeysOf(file: ParsedAgentFile) {
  const written = LORE_HOST_KEYS.filter((key) => key in file.written);

  return HostKeysSchema.parse(
    Object.fromEntries(written.map((key) => [key, file.written[key]])),
  );
}

// Floor keeps `config` open; the row Lore stores holds the catalogue's config.
function catalogConfigOf(config: Record<string, unknown> | undefined) {
  return config ? CatalogConfigSchema.parse(config) : null;
}
