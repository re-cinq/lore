import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";
import { InMemoryRepoSkills } from "./skill-defs-memory.js";
import { PgSkillDefs } from "./skill-defs-pg.js";
import type { RepoSkillsPort, SkillWrite } from "./skill-defs-port.js";

const TEST_DB = testDatabase();
const OWNER = "test-skill-defs";
const WIDGETS = `${OWNER}/widgets`;
const OTHER = `${OWNER}/other`;
const SKILL = "test-skill-defs-review";

const reviewSkill: SkillWrite = {
  name: SKILL,
  title: "Review",
  description: "Reviews the repository's way",
  model: null,
  content: "# Review\nthe repository's way",
};

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.skill_definitions') IS NOT NULL
          AND to_regclass('lore.repos') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "lore.skill_definitions is absent: not migrated" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

function contract(name: string, create: () => Promise<RepoSkillsPort>): void {
  describe(`RepoSkillsPort contract (${name})`, () => {
    it("reads null for acme-review of the repository that holds no row", async () => {
      const skills = await create();

      expect(await skills.repoSkill(OTHER, SKILL)).toBeNull();
    });

    it("reads the row put for the first repository exactly as put, enabled, and nothing for the second", async () => {
      const skills = await create();

      await skills.putRepoSkill(WIDGETS, reviewSkill);

      expect({
        widgets: await skills.repoSkill(WIDGETS, SKILL),
        other: await skills.repoSkill(OTHER, SKILL),
      }).toEqual({
        widgets: {
          ...reviewSkill,
          enabled: true,
          projectId: expect.any(String),
        },
        other: null,
      });
    });

    it("finds the repository's row whatever the letter case of its name", async () => {
      const skills = await create();

      await skills.putRepoSkill(WIDGETS, reviewSkill);

      expect(
        (await skills.repoSkill(WIDGETS.toUpperCase(), SKILL))?.title,
      ).toBe("Review");
    });

    it("replaces the row with the second put, leaving one row", async () => {
      const skills = await create();

      await skills.putRepoSkill(WIDGETS, reviewSkill);
      await skills.putRepoSkill(WIDGETS, { ...reviewSkill, title: "Newer" });

      expect((await skills.repoSkill(WIDGETS, SKILL))?.title).toBe("Newer");
    });

    it("deletes the first repository's row and keeps the second's", async () => {
      const skills = await create();

      await skills.putRepoSkill(WIDGETS, reviewSkill);
      await skills.putRepoSkill(OTHER, reviewSkill);
      await skills.deleteRepoSkill(WIDGETS, SKILL);

      expect({
        widgets: await skills.repoSkill(WIDGETS, SKILL),
        other: (await skills.repoSkill(OTHER, SKILL))?.name,
      }).toEqual({ widgets: null, other: SKILL });
    });
  });
}

contract("memory", async () => new InMemoryRepoSkills());

const pg = await probeTestDatabase(TEST_DB, pgAvailable);

describe.skipIf(!pg.ok)(
  `PgSkillDefs against Postgres (${pg.why || "ran"})`,
  () => {
    const pool = new Pool(TEST_DB.config);

    pools.push(pool);

    async function freshStore(): Promise<PgSkillDefs> {
      await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
      await pool.query(
        "DELETE FROM lore.skill_definitions WHERE name LIKE $1",
        [`${SKILL}%`],
      );
      await pool.query(
        `INSERT INTO lore.repos (owner, name, full_name)
       VALUES ($1, 'widgets', $2), ($1, 'other', $3)`,
        [OWNER, WIDGETS, OTHER],
      );

      return new PgSkillDefs(pool);
    }

    contract("postgres", freshStore);

    it("refuses to put a skill for a repository Lore does not hold", async () => {
      const skills = await freshStore();

      await expect(
        skills.putRepoSkill(`${OWNER}/missing`, reviewSkill),
      ).rejects.toThrow(
        new Error(`${OWNER}/missing is not an onboarded repository`),
      );
    });

    it("serves the first repository its own row and the second the organisation's, for a skill both layers hold", async () => {
      const skills = await freshStore();

      await skills.putOrgSkill({ ...reviewSkill, title: "Organisation" });
      await skills.putRepoSkill(WIDGETS, { ...reviewSkill, title: "Widgets" });

      expect({
        widgets: (await skills.resolve(WIDGETS, SKILL))?.title,
        other: (await skills.resolve(OTHER, SKILL))?.title,
        organisation: (await skills.orgSkill(SKILL))?.title,
      }).toEqual({
        widgets: "Widgets",
        other: "Organisation",
        organisation: "Organisation",
      });
    });

    it("serves the second repository nothing for a skill only the first repository holds", async () => {
      const skills = await freshStore();

      await skills.putRepoSkill(WIDGETS, reviewSkill);

      expect({
        widgets: (await skills.resolve(WIDGETS, SKILL))?.title,
        other: await skills.resolve(OTHER, SKILL),
        organisation: await skills.orgSkill(SKILL),
      }).toEqual({ widgets: "Review", other: null, organisation: null });
    });

    it("serves the organisation's row, not the disabled repository row", async () => {
      const skills = await freshStore();

      await skills.putOrgSkill({ ...reviewSkill, title: "Organisation" });
      await skills.putRepoSkill(WIDGETS, { ...reviewSkill, title: "Widgets" });
      await pool.query(
        "UPDATE lore.skill_definitions SET enabled = false WHERE name = $1 AND project_id IS NOT NULL",
        [SKILL],
      );

      expect((await skills.resolve(WIDGETS, SKILL))?.title).toBe(
        "Organisation",
      );
    });

    it("keeps a disabled repository row disabled when the sync puts it again", async () => {
      const skills = await freshStore();

      await skills.putRepoSkill(WIDGETS, reviewSkill);
      await pool.query(
        "UPDATE lore.skill_definitions SET enabled = false WHERE name = $1",
        [SKILL],
      );
      await skills.putRepoSkill(WIDGETS, { ...reviewSkill, title: "Newer" });

      expect(await skills.repoSkill(WIDGETS, SKILL)).toMatchObject({
        title: "Newer",
        enabled: false,
      });
    });

    it("serves nothing for a disabled organisation row", async () => {
      const skills = await freshStore();

      await skills.putOrgSkill(reviewSkill);
      await pool.query(
        "UPDATE lore.skill_definitions SET enabled = false WHERE name = $1",
        [SKILL],
      );

      expect(await skills.resolve(OTHER, SKILL)).toBeNull();
    });

    it("lists the organisation's rows alone, never a repository's row, even a repository's skill the organisation lacks", async () => {
      const skills = await freshStore();

      await skills.putOrgSkill({ ...reviewSkill, name: `${SKILL}-org` });
      await skills.putRepoSkill(WIDGETS, reviewSkill);

      const listed = (await skills.orgSkills()).map((skill) => skill.name);

      expect({
        organisation: listed.includes(`${SKILL}-org`),
        repository: listed.includes(SKILL),
      }).toEqual({ organisation: true, repository: false });
    });

    it("deletes a repository's row without touching the organisation's row of the same name", async () => {
      const skills = await freshStore();

      await skills.putOrgSkill({ ...reviewSkill, title: "Organisation" });
      await skills.putRepoSkill(WIDGETS, reviewSkill);
      await skills.deleteRepoSkill(WIDGETS, SKILL);

      expect((await skills.orgSkill(SKILL))?.title).toBe("Organisation");
    });

    afterAll(async () => {
      await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
      await pool.query(
        "DELETE FROM lore.skill_definitions WHERE name LIKE $1",
        [`${SKILL}%`],
      );
    });
  },
);
