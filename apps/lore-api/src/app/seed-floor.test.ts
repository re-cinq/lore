import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  seedAndMigrateFloor,
  seedFloor,
  syncPackAtBoot,
  type FloorSeeding,
} from "./seed-floor.js";
import type { PackSyncResult } from "../work/pack/sync-pack.js";
import type { SeedDeps } from "../work/floor/seed-floor-pipelines.js";

const LINE = `line:
  id: walk
  entry: only
  exit: only
  args: {}
  nodes:
    - id: only
  edges: []
`;

const UNCHANGED = false;

function seeding(
  overrides: Partial<SeedDeps>,
  pack: FloorSeeding["pack"] = () =>
    Promise.resolve({ status: "unconfigured" }),
  presence: FloorSeeding["presence"] = () => Promise.resolve({}),
) {
  const logged: string[] = [];
  const imported: string[] = [];
  const waits: number[] = [];
  const background: Promise<void>[] = [];
  const deps: SeedDeps = {
    files: () => Promise.resolve([{ name: "walk.yaml", text: LINE }]),
    env: {},
    heldAgentDefinitions: () => Promise.resolve([]),
    packLines: () => Promise.resolve([]),
    importPipeline: (pipeline) => {
      const id = pipeline.line?.id ?? "";

      imported.push(id);

      return Promise.resolve([{ kind: "assembly-lines", id, changed: true }]);
    },
    ...overrides,
  };
  const floorSeeding: FloorSeeding = {
    configured: () => true,
    deps: () => deps,
    pack,
    presence,
    log: (message) => logged.push(message),
    wait: (ms) => {
      waits.push(ms);

      return Promise.resolve();
    },
    later: (task) => {
      background.push(task());
    },
  };

  return { floorSeeding, logged, imported, waits, background };
}

describe("seedFloor", () => {
  it("puts the line walk and logs it as changed on a floor that did not hold it", async () => {
    const { floorSeeding, logged, imported } = seeding({});

    await seedFloor(null, floorSeeding);

    expect({ logged, imported }).toEqual({
      logged: ["floor pipelines put: assembly-lines/walk"],
      imported: ["walk"],
    });
  });

  it("logs the agents whose model no cluster can run, loop-tdd and onboard, after seeding", async () => {
    const { floorSeeding, logged } = seeding({}, undefined, () =>
      Promise.resolve({
        onboard: { modelAvailable: false },
        reviewer: { modelAvailable: true },
        "loop-tdd": { modelAvailable: false },
        triager: { modelAvailable: "unverified" },
      }),
    );

    await seedFloor(null, floorSeeding);

    expect(logged).toEqual([
      "floor pipelines put: assembly-lines/walk",
      "agents whose model no cluster can run: loop-tdd, onboard",
    ]);
  });

  it("logs none changed when the floor holds the line walk as written", async () => {
    const { floorSeeding, logged } = seeding({
      importPipeline: () =>
        Promise.resolve([
          { kind: "assembly-lines", id: "walk", changed: UNCHANGED },
        ]),
    });

    await seedFloor(null, floorSeeding);

    expect(logged).toEqual(["floor pipelines put: none changed"]);
  });

  it("names walk.yaml and the floor's reason when the floor refuses it", async () => {
    const { floorSeeding, logged } = seeding({
      importPipeline: () => Promise.reject(new Error("invalid station body")),
    });

    await seedFloor(null, floorSeeding);

    expect(logged).toEqual([
      "floor pipelines put: none changed",
      "floor REFUSED, and keeps what it holds for: walk.yaml (invalid station body)",
    ]);
  });

  it("puts walk.yaml again after the start, once the floor that did not answer the first put is back", async () => {
    let asked = 0;
    const { floorSeeding, logged, waits, background } = seeding({
      importPipeline: () => {
        asked += 1;

        return asked === 1
          ? Promise.reject(new TypeError("fetch failed"))
          : Promise.resolve([
              { kind: "assembly-lines", id: "walk", changed: true },
            ]);
      },
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect({ logged, waits }).toEqual({
      logged: [
        "floor pipelines put: none changed",
        "floor did not answer for: walk.yaml (fetch failed). Trying again in the background",
        "floor pipelines put on retry 1: assembly-lines/walk",
      ],
      waits: [5_000],
    });
  });

  it("gives up on walk.yaml after five retries of a floor that stays out of reach, and says the next start puts it", async () => {
    const { floorSeeding, logged, waits, background } = seeding({
      importPipeline: () => Promise.reject(new TypeError("fetch failed")),
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect({ last: logged.at(-1), waits }).toEqual({
      last: "floor still out of reach after 5 retries for: walk.yaml. The next start puts it",
      waits: [5_000, 15_000, 45_000, 120_000, 300_000],
    });
  });

  it("keeps walk.yaml for the next retry and logs why when a retry's read throws", async () => {
    let reads = 0;
    const { floorSeeding, logged, waits, background } = seeding({
      files: () => {
        reads += 1;

        return reads === 2
          ? Promise.reject(new Error("connect ECONNREFUSED"))
          : Promise.resolve([{ name: "walk.yaml", text: LINE }]);
      },
      importPipeline: () => Promise.reject(new TypeError("fetch failed")),
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect({
      first: logged[2],
      last: logged.at(-1),
      waits,
    }).toEqual({
      first: "floor pipeline put FAILED on retry 1, trying again:",
      last: "floor still out of reach after 5 retries for: walk.yaml. The next start puts it",
      waits: [5_000, 15_000, 45_000, 120_000, 300_000],
    });
  });

  it("stops retrying walk.yaml once a retry gets the floor's refusal, and reports it", async () => {
    let asked = 0;
    const { floorSeeding, logged, waits, background } = seeding({
      importPipeline: () => {
        asked += 1;

        return asked === 1
          ? Promise.reject(new TypeError("fetch failed"))
          : Promise.reject(new Error("invalid station body"));
      },
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect({
      waits,
      asked,
      refused: logged.filter((line) => line.includes("REFUSED")),
    }).toEqual({
      waits: [5_000],
      asked: 2,
      refused: [
        "floor REFUSED, and keeps what it holds for: walk.yaml (invalid station body)",
      ],
    });
  });

  it("does not put walk.yaml again when the floor refused it", async () => {
    const { floorSeeding, waits, background } = seeding({
      importPipeline: () => Promise.reject(new Error("invalid station body")),
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect({ waits, started: background.length }).toEqual({
      waits: [],
      started: 0,
    });
  });

  it("retries only the file the floor did not answer, not the one it took", async () => {
    let failOnce = true;
    const { floorSeeding, imported, background } = seeding({
      files: () =>
        Promise.resolve([
          { name: "walk.yaml", text: LINE },
          { name: "run.yaml", text: LINE.replace("id: walk", "id: run") },
        ]),
      importPipeline: (pipeline) => {
        const id = pipeline.line?.id ?? "";

        if (id === "run" && failOnce) {
          failOnce = false;

          return Promise.reject(new TypeError("fetch failed"));
        }
        imported.push(id);

        return Promise.resolve([{ kind: "assembly-lines", id, changed: true }]);
      },
    });

    await seedFloor(null, floorSeeding);
    await Promise.all(background);

    expect(imported).toEqual(["walk", "run"]);
  });

  it("logs the failure and does not throw when reading the files throws", async () => {
    const { floorSeeding, logged } = seeding({
      files: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });

    await seedFloor(null, floorSeeding);

    expect(logged).toEqual([
      "floor pipeline put FAILED — the floor keeps what it holds:",
    ]);
  });

  it("reads no file on a deployment with no floor configured", async () => {
    const { floorSeeding, logged, imported } = seeding({});

    await seedFloor(null, { ...floorSeeding, configured: () => false });

    expect({ logged, imported }).toEqual({ logged: [], imported: [] });
  });
});

describe("syncPackAtBoot", () => {
  const POOL = {} as Pool;
  const APPLIED: PackSyncResult = {
    status: "applied",
    commit: "a1b2c3d",
    changed: ["triager"],
  };

  it("logs the commit and the agents it changed when the pack applies", async () => {
    const { floorSeeding, logged } = seeding({}, () =>
      Promise.resolve(APPLIED),
    );

    await syncPackAtBoot(POOL, floorSeeding);

    expect(logged).toEqual(["pack a1b2c3d applied: triager"]);
  });

  it("logs nothing on a deployment with no pack repo", async () => {
    const { floorSeeding, logged } = seeding({});

    await syncPackAtBoot(POOL, floorSeeding);

    expect(logged).toEqual([]);
  });

  it("logs the lease holder's skip as another replica applying", async () => {
    const { floorSeeding, logged } = seeding({}, () =>
      Promise.resolve({ skipped: "lease held" }),
    );

    await syncPackAtBoot(POOL, floorSeeding);

    expect(logged).toEqual([
      "pack sync skipped: another replica holds the lease",
    ]);
  });

  it("logs the failure the pack recorded without throwing", async () => {
    const { floorSeeding, logged } = seeding({}, () =>
      Promise.resolve({ status: "failed", error: "404 acme/lore-pack" }),
    );

    await syncPackAtBoot(POOL, floorSeeding);

    expect(logged).toEqual([
      "pack sync FAILED, the floor keeps what it holds: 404 acme/lore-pack",
    ]);
  });

  it("logs a thrown sync and does not throw", async () => {
    const { floorSeeding, logged } = seeding({}, () =>
      Promise.reject(new Error("lease table missing")),
    );

    await syncPackAtBoot(POOL, floorSeeding);

    expect(logged).toEqual([
      "pack sync crashed — the floor keeps what it holds:",
    ]);
  });

  it("does not sync the pack on a deployment with no floor configured", async () => {
    const { floorSeeding, logged } = seeding({}, () =>
      Promise.resolve(APPLIED),
    );

    await syncPackAtBoot(POOL, { ...floorSeeding, configured: () => false });

    expect(logged).toEqual([]);
  });
});

describe("seedAndMigrateFloor", () => {
  const POOL = {} as Pool;

  it("seeds the floor first and then runs pending floor migrations once when a database pool is connected", async () => {
    const order: string[] = [];
    const appliedVersions: string[] = [];
    const { floorSeeding, logged } = seeding({
      importPipeline: (pipeline) => {
        const id = pipeline.line?.id ?? "";

        order.push(`seed:${id}`);

        return Promise.resolve([{ kind: "assembly-lines", id, changed: true }]);
      },
    });
    const withMigrations: FloorSeeding = {
      ...floorSeeding,
      migrationDeps: () => ({
        migrations: () =>
          Promise.resolve([
            {
              version: "floor/0001_a",
              migrate: async () => {
                order.push("migrate:floor/0001_a");
              },
            },
          ]),
        applied: () => Promise.resolve([...appliedVersions]),
        floor: {
          updatePrompt: () => Promise.resolve(),
          updateTimeout: () => Promise.resolve(),
          updateSkills: () => Promise.resolve(),
          updateModel: () => Promise.resolve(),
          updateModelFallback: () => Promise.resolve(),
          updateEnv: () => Promise.resolve(),
        },
        markApplied: async (version) => {
          appliedVersions.push(version);
        },
      }),
    };

    await seedAndMigrateFloor(POOL, withMigrations);
    await seedAndMigrateFloor(null, withMigrations);

    expect({ order, appliedVersions, logged }).toEqual({
      order: ["seed:walk", "migrate:floor/0001_a", "seed:walk"],
      appliedVersions: ["floor/0001_a"],
      logged: [
        "floor pipelines put: assembly-lines/walk",
        "floor migrations applied: floor/0001_a",
        "floor pipelines put: assembly-lines/walk",
      ],
    });
  });
});
