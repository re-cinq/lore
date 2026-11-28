import type { components } from "./api/schema";

type ListedModels = components["schemas"]["AgentDefinitionModels"];

export function modelOptionLabel(
  model: { id: string; label: string },
  listed: Pick<ListedModels, "verified" | "models"> | null,
): string {
  const isUnlisted = listed?.verified && !listed.models.includes(model.id);

  return isUnlisted
    ? `${model.label} — not listed on any cluster`
    : model.label;
}
