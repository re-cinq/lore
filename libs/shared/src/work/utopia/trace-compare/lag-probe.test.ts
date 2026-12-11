import { describe, it, expect } from "vitest";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";
import {
  probeItem,
  probeLag,
  standingProbeItem,
  standingProbeShown,
  type LagProbeDeps,
} from "./lag-probe.js";

const STAMP = "20261123T153000Z";

interface Probe {
  deps: LagProbeDeps;
  calls: string[];
}

function probeWith(namedAfterMs: number, detailAfterMs: number): Probe {
  const calls: string[] = [];
  let clock = 0;
  const reads = {
    entitiesByName: async () =>
      clock >= namedAfterMs
        ? [
            {
              id: "e-1",
              name: "probe",
              typeKey: "statement",
              typeLabel: "Statement",
              degree: 1,
            },
          ]
        : [],
    entityDetail: async () => ({
      entity: {
        id: "e-1",
        name: "probe",
        typeKey: "statement",
        typeLabel: "Statement",
        degree: 1,
      },
      facts: clock >= detailAfterMs ? [{ predicate: "validated_by" }] : [],
    }),
  } as unknown as UtopiaGraphReads;

  return {
    calls,
    deps: {
      session: {
        createStatementsSource: async (_kb, name, config) => {
          calls.push(`create ${name} ${JSON.stringify(config)}`);

          return { id: "src-probe", key: "utp_probe" };
        },
        cleanupMissing: async (_kb, id) => {
          calls.push(`cleanup ${id}`);
        },
        deleteSource: async (_kb, id) => {
          calls.push(`delete ${id}`);
        },
      },
      push: async (_source, pushed) => {
        const tombstoned = "deleted" in pushed;

        calls.push(`${tombstoned ? "tombstone" : "push"} ${pushed.externalId}`);

        return { action: tombstoned ? "marked_missing" : "created" };
      },
      reads,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    },
  };
}

const OPTIONS = {
  kbId: "kb-1",
  stamp: STAMP,
  pollMs: 15_000,
  timeoutMs: 120_000,
};

describe("probeLag", () => {
  it("measures 30 s until found by name and 60 s until the validated_by fact shows in entity detail, then tombstones, cleans up and deletes the probe source", async () => {
    const probe = probeWith(30_000, 60_000);
    const measure = await probeLag(probe.deps, OPTIONS);

    expect({ measure, calls: probe.calls }).toEqual({
      measure: {
        statement: `lore-lag-probe:${STAMP}#s0001`,
        byNameMs: 30_000,
        inDetailMs: 60_000,
      },
      calls: [
        `create lore-lag-probe-${STAMP} {"names":"identity"}`,
        `push stmt:lore-lag-probe/${STAMP}#0001`,
        `tombstone stmt:lore-lag-probe/${STAMP}#0001`,
        "cleanup src-probe",
        "delete src-probe",
      ],
    });
  });

  it("returns inDetailMs null after the timeout and still deletes the probe source", async () => {
    const probe = probeWith(Infinity, Infinity);
    const measure = await probeLag(probe.deps, OPTIONS);

    expect({ measure, last: probe.calls.at(-1) }).toEqual({
      measure: {
        statement: `lore-lag-probe:${STAMP}#s0001`,
        byNameMs: null,
        inDetailMs: null,
      },
      last: "delete src-probe",
    });
  });

  it("still removes the probe source when the wait is interrupted, and rethrows the interruption", async () => {
    const probe = probeWith(Infinity, Infinity);

    probe.deps.sleep = async () => {
      throw new Error("interrupted");
    };

    await expect(probeLag(probe.deps, OPTIONS)).rejects.toThrow("interrupted");
    expect(probe.calls.slice(-3)).toEqual([
      `tombstone stmt:lore-lag-probe/${STAMP}#0001`,
      "cleanup src-probe",
      "delete src-probe",
    ]);
  });

  it("names the probe source left in the base when its removal fails", async () => {
    const probe = probeWith(0, 0);

    probe.deps.session.cleanupMissing = async () => {
      throw new Error("utopia answered 503");
    };

    await expect(probeLag(probe.deps, OPTIONS)).rejects.toThrow(
      `lag probe source lore-lag-probe-${STAMP} (src-probe) was not removed from base kb-1`,
    );
  });
});

describe("probeItem", () => {
  it("pushes one probe Statement validated_by one probe Test", () => {
    expect(probeItem(STAMP).s).toEqual([
      [
        null,
        `lore-lag-probe:${STAMP}#s0001`,
        "validated_by",
        `lore-lag-probe:${STAMP}::probe`,
        null,
        {},
        null,
        null,
      ],
    ]);
  });
});

const STANDING_STAMP = "lore-ingest@2026-12-11T09:15:02.123Z";

function readsHolding(values: unknown[]) {
  const asked: string[] = [];
  const reads = {
    entitiesByName: async (kbId: string, name: string) => {
      asked.push(`${kbId} ${name}`);

      return [{ id: "e-probe" }];
    },
    entityDetail: async () => ({
      facts: values.map((value) => ({ predicate: null, value })),
    }),
  } as unknown as UtopiaGraphReads;

  return { asked, reads };
}

describe("standingProbeItem", () => {
  it("states the stamp as probed_at of the repo's one probe statement under the fixed item id", () => {
    expect(standingProbeItem("o/r", STANDING_STAMP)).toEqual({
      externalId: "stmt:lore-lag-probe#0001",
      e: [["lore-lag-probe:o/r#s0001", "Statement", true]],
      s: [
        [
          null,
          "lore-lag-probe:o/r#s0001",
          "probed_at",
          null,
          STANDING_STAMP,
          {},
          null,
          null,
        ],
      ],
    });
  });
});

describe("standingProbeShown", () => {
  const probe = { repo: "o/r", stamp: STANDING_STAMP };

  it("is true when the probe statement's detail holds the stamp as a fact's value, asked by the statement's exact name", async () => {
    const { asked, reads } = readsHolding([{ value: STANDING_STAMP }]);

    expect(await standingProbeShown(reads, "kb-1", probe)).toBe(true);
    expect(asked).toEqual(["kb-1 lore-lag-probe:o/r#s0001"]);
  });

  it("is false while the detail holds only an earlier probe's stamp", async () => {
    const { reads } = readsHolding([
      { value: "lore-ingest@2026-12-11T08:00:00.000Z" },
    ]);

    expect(await standingProbeShown(reads, "kb-1", probe)).toBe(false);
  });

  it("is false before the base holds the probe statement at all", async () => {
    const reads = {
      entitiesByName: async () => [],
    } as unknown as UtopiaGraphReads;

    expect(await standingProbeShown(reads, "kb-1", probe)).toBe(false);
  });
});
