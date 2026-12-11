import { afterEach, describe, expect, it, vi } from "vitest";
import type { LagProbeRecord } from "@re-cinq/lore-shared/otel/trace-metrics.js";
import type { PendingProbe } from "../../../outbound/utopia/lag-probes.js";
import {
  lagProbePass,
  pendingLagProbes,
  startLagProbe,
  type LagProbeSeams,
} from "./lag-probe.js";

const POSTED = Date.parse("2026-12-11T09:15:02.123Z");
const STAMP = "lore-ingest@2026-12-11T09:15:02.123Z";

interface Fake {
  seams: LagProbeSeams;
  pending: PendingProbe[];
  pushed: string[];
  recorded: LagProbeRecord[];
  shown: Set<string>;
  clock: { now: number };
}

function fake(kbId: string | null = "kb-1"): Fake {
  const pending: PendingProbe[] = [];
  const pushed: string[] = [];
  const recorded: LagProbeRecord[] = [];
  const shown = new Set<string>();
  const clock = { now: POSTED };

  return {
    pending,
    pushed,
    recorded,
    shown,
    clock,
    seams: {
      store: {
        begin: async (probe) => {
          if (pending.some((held) => held.repo === probe.repo)) {
            return false;
          }
          pending.push({ ...probe, trigger: "lore-ingest", sent: false });

          return true;
        },
        pending: async () => pending.map((held) => ({ ...held })),
        swap: async (from, to) => {
          const held = pending.find(
            (probe) =>
              probe.repo === from.repo &&
              probe.stamp === from.stamp &&
              probe.sent === from.sent &&
              probe.leaseUntil === from.leaseUntil,
          );

          if (held) {
            Object.assign(held, to);
          }

          return held !== undefined;
        },
        end: async (state) => {
          const at = pending.findIndex(
            (held) =>
              held.repo === state.repo &&
              held.stamp === state.stamp &&
              held.sent === state.sent &&
              held.leaseUntil === state.leaseUntil,
          );

          if (at < 0) {
            return false;
          }
          pending.splice(at, 1);

          return true;
        },
      },
      knowledgeBaseOf: async () => kbId,
      push: async (repo, probeStatement) => {
        pushed.push(
          `${repo} ${probeStatement.externalId} ${String(probeStatement.s[0]?.[4])}`,
        );
      },
      reads: {
        entitiesByName: async () => [{ id: "e-probe" }] as never,
        entityDetail: async () =>
          ({
            facts: [...shown].map((value) => ({ value: { value } })),
          }) as never,
      },
      now: () => clock.now,
      record: (probe) => recorded.push(probe),
    },
  };
}

const POST = { repo: "o/r", trigger: "lore-ingest", postedAt: POSTED } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("startLagProbe", () => {
  it("pushes the repo's probe item stating lore-ingest@<post time> and keeps it waiting", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);

    expect(probe.pushed).toEqual([`o/r stmt:lore-lag-probe#0001 ${STAMP}`]);
    expect(probe.pending).toMatchObject([
      {
        repo: "o/r",
        stamp: STAMP,
        postedAt: POSTED,
        sent: true,
        leaseUntil: 0,
      },
    ]);
    expect(probe.recorded).toEqual([]);
  });

  it("pushes nothing and counts skipped when the repo's earlier probe still waits", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    await startLagProbe(probe.seams, { ...POST, postedAt: POSTED + 60_000 });

    expect(probe.pushed).toEqual([`o/r stmt:lore-lag-probe#0001 ${STAMP}`]);
    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "skipped" },
    ]);
  });

  it("probes nothing for a repo with no test-coverage source", async () => {
    const probe = fake(null);

    await startLagProbe(probe.seams, POST);

    expect(probe.pushed).toEqual([]);
    expect(probe.pending).toEqual([]);
  });

  it("keeps the probe waiting and counts nothing when only the note that its push landed fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const probe = fake();

    probe.seams.store.swap = async () => {
      throw new Error("database gone");
    };
    await startLagProbe(probe.seams, POST);

    expect({
      pending: probe.pending.map((held) => held.sent),
      recorded: probe.recorded,
      warned: warn.mock.calls,
    }).toEqual({
      pending: [false],
      recorded: [],
      warned: [
        [
          "[utopia-lag-probe] o/r: pushed, but not noted as sent: database gone",
        ],
      ],
    });
  });

  it("counts no failure when a poller had already ended the probe whose push threw", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const probe = fake();

    probe.seams.push = async () => {
      throw new Error("utopia answered 504");
    };
    probe.seams.store.end = async () => false;
    await startLagProbe(probe.seams, POST);

    expect(probe.recorded).toEqual([]);
  });

  it("ends the probe, counts failed and resolves when the push throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const probe = fake();

    probe.seams.push = async () => {
      throw new Error("utopia answered 503");
    };
    await startLagProbe(probe.seams, POST);

    expect(probe.pending).toEqual([]);
    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "failed" },
    ]);
    expect(warn.mock.calls).toEqual([
      ["[utopia-lag-probe] o/r: not started: utopia answered 503"],
    ]);
  });
});

describe("lagProbePass", () => {
  it("leaves a probe waiting while the graph reads do not show its stamp", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);

    expect(probe.pending.map((held) => held.stamp)).toEqual([STAMP]);
    expect(probe.recorded).toEqual([]);
  });

  it("records 45 s and ends the probe once the graph reads show its stamp 45 s after the post", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.shown.add(STAMP);
    probe.clock.now = POSTED + 45_000;
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "shown", seconds: 45 },
    ]);
    expect(probe.pending).toEqual([]);
  });

  it("records nothing when another replica ended the shown probe first", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.shown.add(STAMP);
    probe.seams.store.end = async () => false;
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([]);
  });

  it("gives a probe up as expired once it has waited more than a day unseen", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.clock.now = POSTED + 24 * 60 * 60 * 1000 + 1;
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "expired" },
    ]);
    expect(probe.pending).toEqual([]);
  });

  it("sends a probe whose push a restart cut off again with the same stamp, then reads it", async () => {
    const probe = fake();

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: POSTED + 1_000,
    });
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);

    expect(probe.pushed).toEqual([`o/r stmt:lore-lag-probe#0001 ${STAMP}`]);
    expect(probe.pending).toMatchObject([
      { stamp: STAMP, sent: true, leaseUntil: 0 },
    ]);
  });

  it("pushes nothing for a probe whose push another sender still holds", async () => {
    const probe = fake();

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: POSTED + 300_000,
    });
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);

    expect(probe.pushed).toEqual([]);
  });

  it("does not give a probe up past its day while a sender still holds its push", async () => {
    const probe = fake();
    const dayLater = POSTED + 24 * 60 * 60 * 1000 + 1;

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: dayLater + 60_000,
    });
    probe.clock.now = dayLater;
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([]);
  });

  it("ends nothing when another replica took the push of an unsent probe just before its day ran out, after this pass read it", async () => {
    const probe = fake();
    const dayLater = POSTED + 24 * 60 * 60 * 1000 + 1;

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: POSTED + 1_000,
    });
    probe.clock.now = dayLater;
    const read = probe.seams.store.pending;

    probe.seams.store.pending = async () => {
      const stale = await read();

      probe.pending[0]!.leaseUntil = dayLater + 300_000;

      return stale;
    };
    await lagProbePass(probe.seams);

    expect({ recorded: probe.recorded, left: probe.pending.length }).toEqual({
      recorded: [],
      left: 1,
    });
  });

  it("ends a probe it pushed again and saw shown, by the state it left the row in", async () => {
    const probe = fake();

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: POSTED + 1_000,
    });
    probe.shown.add(STAMP);
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);

    expect({ recorded: probe.recorded, left: probe.pending.length }).toEqual({
      recorded: [
        { repo: "o/r", trigger: "lore-ingest", result: "shown", seconds: 30 },
      ],
      left: 0,
    });
  });

  it("ends a probe whose push Utopia keeps refusing as expired after a day, without taking a new hold", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const probe = fake();
    const pushes: number[] = [];

    probe.pending.push({
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest",
      sent: false,
      leaseUntil: POSTED + 1_000,
    });
    probe.seams.push = async () => {
      pushes.push(probe.clock.now);
      throw new Error("utopia answered 403");
    };
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);
    probe.clock.now = POSTED + 24 * 60 * 60 * 1000 + 1;
    await lagProbePass(probe.seams);

    expect({
      pushes,
      recorded: probe.recorded,
      left: probe.pending.length,
    }).toEqual({
      pushes: [POSTED + 30_000],
      recorded: [{ repo: "o/r", trigger: "lore-ingest", result: "expired" }],
      left: 0,
    });
  });

  it("keeps a shown probe while another sender holds its push, and ends it once that hold ran out", async () => {
    const probe = fake();
    const held = {
      repo: "o/r",
      stamp: STAMP,
      postedAt: POSTED,
      trigger: "lore-ingest" as const,
      sent: false,
      leaseUntil: POSTED + 300_000,
    };

    probe.pending.push(held);
    probe.shown.add(STAMP);
    probe.clock.now = POSTED + 30_000;
    await lagProbePass(probe.seams);
    const whileHeld = probe.pending.length;

    probe.clock.now = POSTED + 300_001;
    await lagProbePass(probe.seams);

    expect({
      whileHeld,
      recorded: probe.recorded,
      left: probe.pending.length,
    }).toEqual({
      whileHeld: 1,
      recorded: [
        {
          repo: "o/r",
          trigger: "lore-ingest",
          result: "shown",
          seconds: 300.001,
        },
      ],
      left: 0,
    });
  });

  it("counts the lag to when the read that showed the probe answered", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.shown.add(STAMP);
    probe.clock.now = POSTED + 45_000;
    probe.seams.reads.entitiesByName = async () => {
      probe.clock.now += 20_000;

      return [{ id: "e-probe" }] as never;
    };
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "shown", seconds: 65 },
    ]);
  });

  it("gives a probe up as expired once it has waited more than a day while its graph read fails", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.seams.reads.entitiesByName = async () =>
      Promise.reject(new Error("utopia answered 403"));
    probe.clock.now = POSTED + 24 * 60 * 60 * 1000 + 1;
    await lagProbePass(probe.seams);

    expect(probe.recorded).toEqual([
      { repo: "o/r", trigger: "lore-ingest", result: "expired" },
    ]);
    expect(probe.pending).toEqual([]);
  });

  it("reads at most four waiting probes at once and every one of five", async () => {
    const probe = fake();
    const reading = { now: 0, most: 0, done: 0 };

    for (const repo of ["o/a", "o/b", "o/c", "o/d", "o/e"]) {
      await startLagProbe(probe.seams, { ...POST, repo });
    }
    probe.seams.reads.entitiesByName = async () => {
      reading.now += 1;
      reading.most = Math.max(reading.most, reading.now);
      await new Promise((settled) => setTimeout(settled, 1));
      reading.now -= 1;
      reading.done += 1;

      return [];
    };
    await lagProbePass(probe.seams);

    expect(reading).toEqual({ now: 0, most: 4, done: 5 });
  });

  it("keeps a probe waiting and reads the next repo's when its graph read fails", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    await startLagProbe(probe.seams, { ...POST, repo: "o/second" });
    probe.shown.add(STAMP);
    probe.seams.reads.entitiesByName = async (_kb, name) =>
      name.includes("o/r#")
        ? Promise.reject(new Error("utopia answered 503"))
        : ([{ id: "e-probe" }] as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await lagProbePass(probe.seams);

    expect(probe.pending.map((held) => held.repo)).toEqual(["o/r"]);
    expect(probe.recorded.map((seen) => seen.repo)).toEqual(["o/second"]);
    expect(warn.mock.calls).toEqual([
      ["[utopia-lag-probe] o/r: not read: utopia answered 503"],
    ]);
  });
});

describe("pendingLagProbes", () => {
  it("reports the waiting probe of o/r as 90 s old", async () => {
    const probe = fake();

    await startLagProbe(probe.seams, POST);
    probe.clock.now = POSTED + 90_000;

    expect(await pendingLagProbes(probe.seams)).toEqual([
      { repo: "o/r", trigger: "lore-ingest", seconds: 90 },
    ]);
  });
});
