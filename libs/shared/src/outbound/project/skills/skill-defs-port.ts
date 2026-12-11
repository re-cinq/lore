import type { SkillDefinition } from "../../../domain/models/skill-definition.js";

export type SkillWrite = Omit<SkillDefinition, "enabled" | "projectId">;

/** A repository's own rows of `lore.skill_definitions`, the ones its `.lore/skills` files set; the organisation's rows are another set. */
export interface RepoSkillsPort {
  /** The repository's row of the skill with its enabled flag, or null. */
  repoSkill(repo: string, name: string): Promise<SkillDefinition | null>;
  /** Writes the repository's row, keeping its enabled flag; a repository Lore does not hold is refused. */
  putRepoSkill(repo: string, skill: SkillWrite): Promise<void>;
  deleteRepoSkill(repo: string, name: string): Promise<void>;
}
