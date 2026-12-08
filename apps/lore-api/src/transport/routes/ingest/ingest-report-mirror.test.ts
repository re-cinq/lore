import { afterEach, describe, expect, it, vi } from "vitest";
import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { recordUtopiaMirrorFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import {
  mirrorOwedPart,
  mirrorReportDelta,
  type ReportDelta,
} from "./ingest-report-mirror.js";
import {
  LeaseLost,
  LeaseUnconfirmed,
} from "../../../work/utopia/test-coverage/part-lease.js";

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordUtopiaMirrorFailure: vi.fn(),
}));

const COMMIT = "5acefde73b0c0d0e0f";
const TESTS = [
  { id: "src/a.test.ts::adds", name: "adds", file: "src/a.test.ts" },
  { id: "src/a.test.ts::drops", name: "drops", file: "src/a.test.ts" },
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(recordUtopiaMirrorFailure).mockClear();
});

describe("the line a test-report chunk logs", () => {
  it("says chunk 2/5 of re-cinq/lore's test report at 5acefde73 mirrored its 2 tests in 7s", async () => {
    expect(
      await logOf(async () => undefined, { seq: 2, total: 5 }, [4_000, 11_000]),
    ).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 2/5: 2 tests, mirrored in 7s",
    ]);
  });

  it("calls a report that fits one body chunk 1/1", async () => {
    expect(await logOf(async () => undefined, {}, [0, 0])).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 1/1: 2 tests, mirrored in 0s",
    ]);
  });

  it("counts 0 tests for chunk 4/4 that carries no report", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);

    vi.spyOn(Date, "now").mockReturnValue(0);
    await mirrorOwedPart(
      deltaDeps(async () => undefined),
      {
        repo: "re-cinq/lore",
        delta: { commit: COMMIT, seq: 4, total: 4 },
        arrivedAt: 0,
      },
    );

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 4/4: 0 tests, mirrored in 0s",
    ]);
  });

  it("says the mirror of chunk 1/1 failed when it rejected with null", async () => {
    expect(await logOf(() => Promise.reject(null), {}, [0, 0])).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 1/1: 2 tests, mirror failed after 0s: null",
    ]);
  });

  it("says the mirror of chunk 1/1 failed when it threw undefined before returning a promise", async () => {
    const throwsAtOnce = (() => {
      throw undefined;
    }) as unknown as IngestDeltaDeps["mirrorReport"];

    expect(await logOf(throwsAtOnce, {}, [0, 0])).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 1/1: 2 tests, mirror failed after 0s: undefined",
    ]);
  });

  it("says the mirror of chunk 3/3 failed after 12s with Utopia's reason", async () => {
    expect(
      await logOf(
        async () => {
          throw new Error("fetch failed");
        },
        { seq: 3, total: 3 },
        [1_000, 13_000],
      ),
    ).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 3/3: 2 tests, mirror failed after 12s: fetch failed",
    ]);
  });
});

async function logOf(
  mirrorReport: IngestDeltaDeps["mirrorReport"],
  part: { seq?: number; total?: number },
  times: number[],
): Promise<string[]> {
  const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const clock = vi.spyOn(Date, "now");

  times.forEach((time) => clock.mockReturnValueOnce(time));
  await mirrorOwedPart(deltaDeps(mirrorReport), {
    repo: "re-cinq/lore",
    delta: { commit: COMMIT, report: { tests: TESTS, results: [] }, ...part },
    arrivedAt: 0,
  }).catch(() => undefined);

  return logged.mock.calls.map(([line]) => String(line));
}

describe("a test-report chunk CI sends", () => {
  it("is kept as owed to Utopia with its commit, report and part 1/2, and nothing is mirrored while CI waits", async () => {
    const mirrored: unknown[] = [];
    const owed: unknown[] = [];
    const deps = {
      mirrorReport: async (...args: unknown[]) => mirrored.push(args),
      oweReportPart: async (...args: unknown[]) => owed.push(args),
    } as unknown as IngestDeltaDeps;

    await mirrorReportDelta(deps, "re-cinq/lore", chunk(1));

    expect({ owed, mirrored }).toEqual({
      owed: [["re-cinq/lore", { ...chunk(1) }]],
      mirrored: [],
    });
  });

  it("keeps the deleted src/gone.test.ts and the guarded src/old.test.ts with the part, so their tombstones are owed too", async () => {
    const owed: ReportDelta[] = [];
    const deps = {
      oweReportPart: async (_repo: string, delta: ReportDelta) => {
        owed.push(delta);
      },
    } as unknown as IngestDeltaDeps;

    await mirrorReportDelta(deps, "re-cinq/lore", {
      ...chunk(2),
      deleted: ["src/gone.test.ts", "src/old.test.ts"],
      guarded: ["src/old.test.ts"],
    });

    expect(owed.map(({ deleted, guarded }) => ({ deleted, guarded }))).toEqual([
      {
        deleted: ["src/gone.test.ts", "src/old.test.ts"],
        guarded: ["src/old.test.ts"],
      },
    ]);
  });
});

describe("an owed test-report chunk the worker mirrors", () => {
  it("rejects with fetch failed when the push of chunk 1/2 failed, so the part stays owed, and counts no mirror failure yet", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = deltaDeps(async () => {
      throw new Error("fetch failed");
    });

    await expect(
      mirrorOwedPart(deps, {
        repo: "re-cinq/lore",
        delta: chunk(1),
        arrivedAt: 0,
      }),
    ).rejects.toThrow("fetch failed");
    expect(vi.mocked(recordUtopiaMirrorFailure)).not.toHaveBeenCalled();
  });

  it("tombstones src/gone.test.ts even when the push of its chunk failed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const unmirrored: string[][] = [];
    const deps = {
      mirrorReport: async () => {
        throw new Error("utopia answered 503: busy");
      },
      unmirrorTests: async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
    } as unknown as IngestDeltaDeps;

    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
      arrivedAt: 0,
    }).catch(() => undefined);

    expect(unmirrored).toEqual([["src/gone.test.ts"]]);
  });

  it("tombstones no deleted test file and rejects with the lost lease once another worker took chunk 2/2 during its push", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const lost = new LeaseLost({ id: "7", repo: "re-cinq/lore" });
    const unmirrored: string[][] = [];
    let pushed = false;
    const deps = {
      mirrorReport: async () => {
        pushed = true;
      },
      unmirrorTests: async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
    } as unknown as IngestDeltaDeps;

    const failure = await mirrorOwedPart(
      deps,
      {
        repo: "re-cinq/lore",
        delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
        arrivedAt: 0,
      },
      () => (pushed ? Promise.reject(lost) : Promise.resolve()),
    ).catch((error: unknown) => error);

    expect({ failure, unmirrored }).toEqual({ failure: lost, unmirrored: [] });
  });

  it("posts no tombstone for the guarded src/y.test.ts once another worker took chunk 2/2 after src/x.test.ts's tombstone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const lost = new LeaseLost({ id: "7", repo: "re-cinq/lore" });
    const unmirrored: string[][] = [];
    const deps = {
      mirrorReport: async () => undefined,
      unmirrorTests: async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
      defaultBranchHead: async () => "h".repeat(40),
      readAt: async () => null,
    } as unknown as IngestDeltaDeps;
    const guarded = ["src/x.test.ts", "src/y.test.ts"];

    const failure = await mirrorOwedPart(
      deps,
      {
        repo: "re-cinq/lore",
        delta: { ...chunk(2), deleted: guarded, guarded },
        arrivedAt: 0,
      },
      () => (unmirrored.length > 0 ? Promise.reject(lost) : Promise.resolve()),
    ).catch((error: unknown) => error);

    expect({ failure, unmirrored }).toEqual({
      failure: lost,
      unmirrored: [["src/x.test.ts"]],
    });
  });

  it("rejects chunk 2/2 with SQLSTATE 57P03 and posts no tombstone when the lease could not be renewed before src/gone.test.ts's tombstone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const unconfirmed = new LeaseUnconfirmed(
      Object.assign(new Error("terminating connection"), { code: "57P03" }),
    );
    const unmirrored: string[][] = [];
    const deps = {
      unmirrorTests: async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
    } as unknown as IngestDeltaDeps;

    const failure = await mirrorOwedPart(
      deps,
      {
        repo: "re-cinq/lore",
        delta: { commit: COMMIT, deleted: ["src/gone.test.ts"] },
        arrivedAt: 0,
      },
      () => Promise.reject(unconfirmed),
    ).catch((error: unknown) => error);

    expect({
      code: (failure as LeaseUnconfirmed).code,
      unmirrored,
      counted: vi.mocked(recordUtopiaMirrorFailure).mock.calls.length,
    }).toEqual({ code: "57P03", unmirrored: [], counted: 0 });
  });

  it("hands the mirror of chunk 2/2 a fence that checks the one the worker passed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const checks: string[] = [];

    await mirrorOwedPart(
      deltaDeps(async (_repo, mirrored) => {
        await mirrored.fence?.();
      }),
      { repo: "re-cinq/lore", delta: chunk(2), arrivedAt: 0 },
      async () => {
        checks.push("worker");
      },
    );

    expect(checks).toEqual(["worker"]);
  });

  it("posts no tombstone for src/gone.test.ts once the lease of chunk 2/2 could not be renewed during its push, though Postgres answered again after", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const unconfirmed = new LeaseUnconfirmed(
      Object.assign(new Error("terminating connection"), { code: "57P03" }),
    );
    const unmirrored: string[][] = [];
    let failsLeft = 1;
    const deps = {
      ...deltaDeps(async (_repo, mirrored) => {
        await mirrored.fence?.();
      }),
      unmirrorTests: async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
    } as unknown as IngestDeltaDeps;

    const failure = await mirrorOwedPart(
      deps,
      {
        repo: "re-cinq/lore",
        delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
        arrivedAt: 0,
      },
      () => (failsLeft-- > 0 ? Promise.reject(unconfirmed) : Promise.resolve()),
    ).catch((error: unknown) => error);

    expect({ failure, unmirrored }).toEqual({
      failure: unconfirmed,
      unmirrored: [],
    });
  });

  it("hands the mirror of chunk 2/2 the time CI sent it, not the time the worker took it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(Date, "now").mockReturnValue(900_000);
    const arrivals: (number | undefined)[] = [];
    const deps = deltaDeps(async (_repo, { arrivedAt }) => {
      arrivals.push(arrivedAt);
    });

    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: chunk(2),
      arrivedAt: 1_000,
    });

    expect(arrivals).toEqual([1_000]);
  });
});

function chunk(seq: number): ReportDelta {
  return {
    commit: COMMIT,
    report: { tests: TESTS, results: [] },
    seq,
    total: 2,
  };
}

function deltaDeps(mirrorReport: IngestDeltaDeps["mirrorReport"]) {
  return { mirrorReport } as unknown as IngestDeltaDeps;
}
