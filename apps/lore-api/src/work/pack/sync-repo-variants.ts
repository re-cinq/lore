import { isDeepStrictEqual } from "node:util";
import type { AgentSettings } from "@re-cinq/floor-client";
import type { Refusal } from "@re-cinq/floor-pipeline";
import type { FloorAgentDefs } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import { variantOf } from "./repo-agent-variant.js";
import { agentOfRepoFile, type RepoPackOverlay } from "./repo-pack-loader.js";

/** What the sync needs of the floor to write a repository's variants. */
export type VariantFloor = Pick<FloorAgentDefs, "variantOf" | "replaceVariant">;

export async function writeVariants(
  floor: VariantFloor,
  repo: string,
  agents: RepoPackOverlay["agents"],
): Promise<string[]> {
  const written = [...agents].filter(([, agent]) => agent.source !== "new");
  const changed: string[] = [];

  for (const [name, agent] of written) {
    if (await putIfDiffers(floor, repo, name, variantOf(agent))) {
      changed.push(`variant/${name}`);
    }
  }

  return changed;
}

async function putIfDiffers(
  floor: VariantFloor,
  repo: string,
  name: string,
  wanted: Partial<AgentSettings>,
): Promise<boolean> {
  const held = await floor.variantOf(repo, name);

  if (isDeepStrictEqual(held ?? {}, wanted)) {
    return false;
  }

  await floor.replaceVariant(repo, name, wanted);

  return true;
}

export interface AgentsLeftBehind {
  removed: string[];
  /** Variants whose file is refused now: they stay as they were. */
  kept: RepoPackSync["agents"];
}

/** Only an agent the last sync listed is ours to remove: a variant the row never listed was written by someone else. */
export function agentsLeftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): AgentsLeftBehind {
  const refusedNames = new Set(
    refused.flatMap((file) => agentOfRepoFile(file.path) ?? []),
  );
  const absent = (previous?.agents ?? []).filter(
    (agent) => agent.source !== "new" && !overlay.agents.has(agent.name),
  );

  return {
    removed: absent
      .filter((agent) => !refusedNames.has(agent.name))
      .map((agent) => agent.name),
    kept: absent.filter((agent) => refusedNames.has(agent.name)),
  };
}

export async function removeVariants(
  floor: VariantFloor,
  repo: string,
  names: string[],
): Promise<string[]> {
  const removed: string[] = [];

  for (const name of names) {
    if ((await floor.variantOf(repo, name)) !== null) {
      await floor.replaceVariant(repo, name, {});
      removed.push(`removed-variant/${name}`);
    }
  }

  return removed;
}
