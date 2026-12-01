import type { components } from "@/lib/api/schema";

type BaseImageId = NonNullable<
  NonNullable<components["schemas"]["Repo"]["settings"]>["base_image"]
>;

/** Keyed by the ids lore-api's OpenAPI lists, so an image added to or dropped from its list fails this file's typecheck until it is labelled here. */
const LABELS: Record<BaseImageId, string> = {
  "ghcr.io/re-cinq/lore-agent:latest": "Lore agent (default)",
  "ghcr.io/re-cinq/lore-agent-node:latest": "Lore agent, Node.js",
  "ghcr.io/re-cinq/lore-agent-python:latest": "Lore agent, Python",
  "ghcr.io/re-cinq/lore-agent-go:latest": "Lore agent, Go",
};

export const APPROVED_IMAGES: ReadonlyArray<{ id: string; label: string }> =
  Object.entries(LABELS).map(([id, label]) => ({ id, label }));
