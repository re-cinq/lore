// AgentDefinition aliases the OpenAPI-generated schema (ADR-035; scripts/check-openapi-drift.sh guards it) — no longer hand-copied. KNOWN_MODELS stays here: a curated dropdown, not part of any response.
import type { components } from "./api/schema";

/** One resolved agent definition, as the API serves it. */
export type AgentDefinition = Omit<
  Extract<components["schemas"]["AgentDefinitionRead"], { name: string }>,
  "pack_managed"
> & {
  /** The client's pack owns this org default, so it is read-only here (specs/client-packs); absent on a definition being written. */
  pack_managed?: boolean;
};

export const KNOWN_MODELS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-fable-5", label: "Fable 5" },
  { id: "gemini-4-argon", label: "Gemini 4 Argon" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  { id: "gemini-3.7-flash", label: "Gemini 3.7 Flash" },
];
