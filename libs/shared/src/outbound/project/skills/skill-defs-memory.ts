import type { SkillDefinition } from "../../../domain/models/skill-definition.js";
import type { RepoSkillsPort, SkillWrite } from "./skill-defs-port.js";

export class InMemoryRepoSkills implements RepoSkillsPort {
  private readonly rows = new Map<string, SkillDefinition>();

  async repoSkill(repo: string, name: string): Promise<SkillDefinition | null> {
    const row = this.rows.get(keyOf(repo, name));

    return row ? structuredClone(row) : null;
  }

  async putRepoSkill(repo: string, skill: SkillWrite): Promise<void> {
    const held = this.rows.get(keyOf(repo, skill.name));

    this.rows.set(keyOf(repo, skill.name), {
      ...skill,
      enabled: held?.enabled ?? true,
      projectId: repo.toLowerCase(),
    });
  }

  async deleteRepoSkill(repo: string, name: string): Promise<void> {
    this.rows.delete(keyOf(repo, name));
  }

  /** The names this repository holds rows for, as a test reads them. */
  namesOf(repo: string): string[] {
    return [...this.rows.values()]
      .filter((row) => row.projectId === repo.toLowerCase())
      .map((row) => row.name)
      .sort();
  }
}

function keyOf(repo: string, name: string): string {
  return `${repo.toLowerCase()}/${name}`;
}
