import { z } from "zod";
import { withCallerBearer } from "@re-cinq/lore-shared/http/caller-bearer.js";
import {
  SkillDefinitionSchema,
  type SkillDefinition,
} from "@re-cinq/lore-shared/models/skill-definition.js";
import {
  proxyGetApi,
  type ProxyResult,
} from "@re-cinq/lore-server-core/proxy.js";

const SkillsListBody = z.object({ skills: z.array(SkillDefinitionSchema) });
const ServedSkillBody = z.object({ skill: SkillDefinitionSchema });

/** The org's skill catalogue as lore-api serves it, or null when the API cannot be reached or refuses. */
export async function readCatalogue(): Promise<SkillDefinition[] | null> {
  const res = await proxyGetApi("/api/skill-definitions");

  return res.ok ? SkillsListBody.parse(JSON.parse(res.body)).skills : null;
}

/** What lore-api answered for one skill: the skill, no such enabled skill, a refusal of the credential, or nothing usable. */
export type SkillRead =
  | { kind: "found"; skill: SkillDefinition }
  | { kind: "missing" }
  | { kind: "denied" }
  | { kind: "unreachable" };

/** The skill a pod downloads, as lore-api resolves it for the credential asking. The pod's own bearer, when it has one, makes lore-api answer for the pod's repository, which it learns from that token alone; a bearer lore-api refuses is asked again as the gateway itself, so the pod gets the organisation's skill. */
export async function readServedSkill(
  name: string,
  podBearer: string | undefined,
): Promise<SkillRead> {
  const asPod = podBearer
    ? await withCallerBearer(podBearer, () => readOneSkill(name))
    : null;

  return asPod && asPod.kind !== "denied" ? asPod : readOneSkill(name);
}

async function readOneSkill(name: string): Promise<SkillRead> {
  return skillReadOf(
    await proxyGetApi(`/api/skill-definitions/${encodeURIComponent(name)}`),
  );
}

function skillReadOf(res: ProxyResult): SkillRead {
  if (res.ok) {
    return {
      kind: "found",
      skill: ServedSkillBody.parse(JSON.parse(res.body)).skill,
    };
  }

  if (res.reason === "denied") {
    return { kind: "denied" };
  }

  return res.reason === "unreachable" && res.status === 404
    ? { kind: "missing" }
    : { kind: "unreachable" };
}
