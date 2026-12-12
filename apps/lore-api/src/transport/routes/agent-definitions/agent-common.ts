import { z } from "zod";
import { ResolvedAgentDefinitionSchema } from "@re-cinq/lore-shared/models/agent-definition.js";

export const repoOf = (params: Record<string, string>) =>
  `${params.owner}/${params.repo}`;

/** A resolved definition and whether the client's pack owns it: a pack-managed org default is read-only (specs/client-packs). */
export const PackAwareAgentSchema = ResolvedAgentDefinitionSchema.extend({
  pack_managed: z.boolean(),
});

/** Marks each ORG DEFAULT the pack manages; a project variant is the repo's own and stays editable. */
export function withPackManaged<
  Agent extends { name: string; project_id: string | null },
>(
  agents: Agent[],
  packAgents: string[],
): Array<Agent & { pack_managed: boolean }> {
  return agents.map((agent) => ({
    ...agent,
    pack_managed: !agent.project_id && packAgents.includes(agent.name),
  }));
}
