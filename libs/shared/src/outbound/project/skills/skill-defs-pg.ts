import type { PgPool } from "../../memory-store.js";
import { fromRow, selectList, type DbRow } from "../../../lib/row.js";
import {
  SKILL_DEFINITION_COLUMNS,
  SKILL_DEFINITION_TABLE,
  type SkillDefinition,
} from "../../../domain/models/skill-definition.js";

import type { RepoSkillsPort, SkillWrite } from "./skill-defs-port.js";
import { enforceTrue } from "../../../lib/enforce.js";

export interface SkillDefsReadPort {
  resolve(repo: string, name: string): Promise<SkillDefinition | null>;
}

const RESOLVE_SKILL_SQL = `SELECT ${selectList(SKILL_DEFINITION_COLUMNS, "s")}
    FROM ${SKILL_DEFINITION_TABLE} s
    LEFT JOIN lore.repos r ON r.id = s.project_id
   WHERE s.name = $1 AND s.enabled AND (s.project_id IS NULL OR lower(r.full_name) = lower($2))`;

/** The enabled project row over the enabled org row: a disabled row of either is never served; the one optional field, model, falls through to the org row when the project leaves it unset. */
export function resolveSkill(
  project: SkillDefinition | null,
  org: SkillDefinition | null,
): SkillDefinition | null {
  if (!project) {
    return org;
  }

  return { ...project, model: project.model ?? org?.model ?? null };
}

const LIST_ORG_SKILLS_SQL = `SELECT ${selectList(SKILL_DEFINITION_COLUMNS)}
    FROM ${SKILL_DEFINITION_TABLE} WHERE project_id IS NULL ORDER BY name`;

const ORG_SKILL_SQL = `SELECT ${selectList(SKILL_DEFINITION_COLUMNS)}
    FROM ${SKILL_DEFINITION_TABLE} WHERE name = $1 AND project_id IS NULL`;

const PUT_ORG_SKILL_SQL = `INSERT INTO ${SKILL_DEFINITION_TABLE} (name, title, description, model, content, enabled)
    VALUES ($1, $2, $3, $4, $5, true)
    ON CONFLICT (name) WHERE project_id IS NULL DO UPDATE SET title = EXCLUDED.title,
      description = EXCLUDED.description, model = EXCLUDED.model, content = EXCLUDED.content, updated_at = now()`;

const DELETE_ORG_SKILL_SQL = `DELETE FROM ${SKILL_DEFINITION_TABLE} WHERE name = $1 AND project_id IS NULL`;

const REPO_SKILL_SQL = `SELECT ${selectList(SKILL_DEFINITION_COLUMNS, "s")}
    FROM ${SKILL_DEFINITION_TABLE} s
    JOIN lore.repos r ON r.id = s.project_id
   WHERE s.name = $1 AND s.project_id IS NOT NULL AND lower(r.full_name) = lower($2)`;

const PUT_REPO_SKILL_SQL = `INSERT INTO ${SKILL_DEFINITION_TABLE} (name, title, description, model, content, enabled, project_id)
    SELECT $1, $2, $3, $4, $5, true, r.id FROM lore.repos r WHERE lower(r.full_name) = lower($6)
    ON CONFLICT (name, project_id) WHERE project_id IS NOT NULL DO UPDATE SET title = EXCLUDED.title,
      description = EXCLUDED.description, model = EXCLUDED.model, content = EXCLUDED.content, updated_at = now()
    RETURNING name`;

const DELETE_REPO_SKILL_SQL = `DELETE FROM ${SKILL_DEFINITION_TABLE}
    WHERE name = $1 AND project_id IN (SELECT id FROM lore.repos WHERE lower(full_name) = lower($2))`;

export class PgSkillDefs implements SkillDefsReadPort, RepoSkillsPort {
  constructor(private readonly pool: PgPool) {}

  async resolve(repo: string, name: string): Promise<SkillDefinition | null> {
    const { rows } = await this.pool.query<DbRow>(RESOLVE_SKILL_SQL, [
      name,
      repo,
    ]);
    const defs = rows.map((row) =>
      fromRow<SkillDefinition>(SKILL_DEFINITION_COLUMNS, row),
    );

    return resolveSkill(
      defs.find((def) => def.projectId !== null) ?? null,
      defs.find((def) => def.projectId === null) ?? null,
    );
  }

  /** The organisation's rows alone: a repository's rows are never listed. */
  async orgSkills(): Promise<SkillDefinition[]> {
    const { rows } = await this.pool.query<DbRow>(LIST_ORG_SKILLS_SQL);

    return rows.map((row) =>
      fromRow<SkillDefinition>(SKILL_DEFINITION_COLUMNS, row),
    );
  }

  async orgSkill(name: string): Promise<SkillDefinition | null> {
    const { rows } = await this.pool.query<DbRow>(ORG_SKILL_SQL, [name]);

    return rows[0]
      ? fromRow<SkillDefinition>(SKILL_DEFINITION_COLUMNS, rows[0])
      : null;
  }

  /** A new row is enabled; an existing one keeps its flag. */
  async putOrgSkill(skill: SkillWrite): Promise<void> {
    await this.pool.query(PUT_ORG_SKILL_SQL, [
      skill.name,
      skill.title,
      skill.description,
      skill.model,
      skill.content,
    ]);
  }

  async deleteOrgSkill(name: string): Promise<void> {
    await this.pool.query(DELETE_ORG_SKILL_SQL, [name]);
  }

  async repoSkill(repo: string, name: string): Promise<SkillDefinition | null> {
    const { rows } = await this.pool.query<DbRow>(REPO_SKILL_SQL, [name, repo]);

    return rows[0]
      ? fromRow<SkillDefinition>(SKILL_DEFINITION_COLUMNS, rows[0])
      : null;
  }

  /** A new row is enabled; an existing one keeps its flag. */
  async putRepoSkill(repo: string, skill: SkillWrite): Promise<void> {
    const { rows } = await this.pool.query(PUT_REPO_SKILL_SQL, [
      skill.name,
      skill.title,
      skill.description,
      skill.model,
      skill.content,
      repo,
    ]);

    enforceTrue(
      rows.length > 0,
      Error,
      `${repo} is not an onboarded repository`,
    );
  }

  async deleteRepoSkill(repo: string, name: string): Promise<void> {
    await this.pool.query(DELETE_REPO_SKILL_SQL, [name, repo]);
  }
}
