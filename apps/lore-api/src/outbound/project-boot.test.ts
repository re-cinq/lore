import { describe, expect, it } from "vitest";
import pg from "pg";
import { Project } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { PROJECTS_PER_POOL, projectOn } from "./project-boot.js";

function countingBuilds() {
  const built: string[] = [];
  const build = async (_pool: unknown, repo: string) => {
    built.push(repo);

    return new Project(repo, new Map(), {});
  };

  return { built, build };
}

function buildsFailingFirst() {
  const { built, build } = countingBuilds();

  return {
    built,
    build: async (pool: unknown, repo: string) => {
      const project = await build(pool, repo);

      enforceTrue(built.length > 1, Error, "agent definitions unreachable");

      return project;
    },
  };
}

describe("projectOn", () => {
  it("answers re-cinq/lore's one Project on a pool however often it is asked, and another for re-cinq/other or another pool", async () => {
    const pool = new pg.Pool();
    const otherPool = new pg.Pool();
    const lore = await projectOn(pool, "re-cinq/lore");

    expect({
      again: (await projectOn(pool, "re-cinq/lore")) === lore,
      otherRepo: (await projectOn(pool, "re-cinq/other")) === lore,
      otherPool: (await projectOn(otherPool, "re-cinq/lore")) === lore,
      repo: lore.fullName,
    }).toEqual({
      again: true,
      otherRepo: false,
      otherPool: false,
      repo: "re-cinq/lore",
    });
  });

  it("builds re-cinq/lore again after its first build failed, and keeps the second", async () => {
    const pool = new pg.Pool();
    const { built, build } = buildsFailingFirst();

    await expect(projectOn(pool, "re-cinq/lore", build)).rejects.toThrow(
      new Error("agent definitions unreachable"),
    );
    const second = await projectOn(pool, "re-cinq/lore", build);

    expect({
      third: (await projectOn(pool, "re-cinq/lore", build)) === second,
      built,
    }).toEqual({ third: true, built: ["re-cinq/lore", "re-cinq/lore"] });
  });

  it("builds repo-0 again once 256 other repositories joined the pool after it", async () => {
    const pool = new pg.Pool();
    const { built, build } = countingBuilds();

    for (let index = 0; index <= PROJECTS_PER_POOL; index += 1) {
      await projectOn(pool, `o/repo-${index}`, build);
    }
    await projectOn(pool, "o/repo-0", build);

    expect(built.filter((repo) => repo === "o/repo-0")).toHaveLength(2);
  });

  it("keeps repo-0 while 255 other repositories joined the pool after it", async () => {
    const pool = new pg.Pool();
    const { built, build } = countingBuilds();

    for (let index = 0; index < PROJECTS_PER_POOL; index += 1) {
      await projectOn(pool, `o/repo-${index}`, build);
    }
    await projectOn(pool, "o/repo-0", build);

    expect(built.filter((repo) => repo === "o/repo-0")).toHaveLength(1);
  });
});
