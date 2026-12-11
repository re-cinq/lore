import type { AgentDefinitionBody, DefinitionApi } from "@re-cinq/floor-client";
import type { AgentLayers, Variant } from "./agent-defs-floor.js";

const HOST_PREFIX = /^[^/]+\/(?=[^/]+\/[^/]+$)/;

interface VariantEntry {
  key: string;
  variant: Variant;
}

/** A repo's name as the floor matches it: case-insensitive, with or without a host. */
export function canonicalRepo(repo: string): string {
  return repo.toLowerCase().replace(HOST_PREFIX, "");
}

export function variantEntry(
  body: AgentDefinitionBody,
  repo: string,
): VariantEntry | undefined {
  const found = Object.entries(body.variants ?? {}).find(
    ([key]) => canonicalRepo(key) === canonicalRepo(repo),
  );

  return found ? { key: found[0], variant: found[1] } : undefined;
}

export function layersOf(
  rows: Awaited<ReturnType<DefinitionApi<AgentDefinitionBody>["list"]>>,
  repo: string,
): AgentLayers[] {
  return rows
    .map((row) => ({
      name: row.id,
      settings: row.body.settings,
      variant: variantEntry(row.body, repo)?.variant ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
