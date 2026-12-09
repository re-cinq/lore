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

  it("hands the upload run-a CI sent to the mirror push, and none for a runner that sent ''", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const pushed: unknown[] = [];
    const deps = deltaDeps(async (_repo, mirrored) => {
      pushed.push((mirrored as { upload?: string }).upload);
    });
    const owed = (upload: string) => ({
      repo: "re-cinq/lore",
      delta: { commit: COMMIT, report: { tests: TESTS, results: [] }, upload },
      arrivedAt: 0,
    });

    await mirrorOwedPart(deps, owed("run-a"));
    await mirrorOwedPart(deps, owed(""));

    expect(pushed).toEqual(["run-a", undefined]);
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

describe("the tombstones of an owed test-report chunk", () => {
  it("keeps chunk 2/2 owed with Utopia's 503 when src/gone.test.ts's tombstone failed after its report landed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({ fails: { "src/gone.test.ts": "503" } });

    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect(failure).toEqual(new Error("utopia answered 503: busy"));
  });

  it("still tombstones the guarded src/y.test.ts after src/x.test.ts's failed, and rejects with x's failure", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({ fails: { "src/x.test.ts": "503" } });
    const guarded = ["src/x.test.ts", "src/y.test.ts"];

    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: guarded, guarded },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect({ failure, unmirrored: deps.unmirrored }).toEqual({
      failure: new Error("utopia answered 503: busy"),
      unmirrored: [["src/x.test.ts"], ["src/y.test.ts"]],
    });
  });

  it("rejects with the report's fetch failed, not src/gone.test.ts's 503, when both failed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({
      fails: { "src/gone.test.ts": "503" },
      report: new Error("fetch failed"),
    });

    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect(failure).toEqual(new Error("fetch failed"));
  });

  it("rejects with src/gone.test.ts's fetch failed when Utopia refused the report with a 422, so the part is sent again rather than given up", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({
      report: new Error("utopia answered 422: invalid"),
    });

    deps.unmirrorTests = async () => {
      throw new Error("fetch failed");
    };
    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect(failure).toEqual(new Error("fetch failed"));
  });

  it("rejects with src/y.test.ts's fetch failed, not src/x.test.ts's 422, so the part is sent again rather than given up", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({});
    const guarded = ["src/x.test.ts", "src/y.test.ts"];

    deps.unmirrorTests = async (_repo, [path]) => {
      throw new Error(
        path === "src/x.test.ts"
          ? "utopia answered 422: invalid"
          : "fetch failed",
      );
    };
    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), deleted: guarded, guarded },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect(failure).toEqual(new Error("fetch failed"));
  });

  it("tombstones src/old.test.ts, which the ledger holds when the worker mirrors chunk 2/2 and its tree leaves out, and keeps src/kept.test.ts", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({
      held: ["src/kept.test.ts", "src/old.test.ts"],
    });

    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), tree: ["src/kept.test.ts"] },
      arrivedAt: 0,
    });

    expect(deps.unmirrored).toEqual([["src/old.test.ts"]]);
  });

  it("tombstones src/old.test.ts that an earlier report's part pushed after CI sent the last part, and keeps src/back.test.ts, which the default branch's head holds", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const held: string[] = [
      "src/kept.test.ts",
      "src/also.test.ts",
      "src/back.test.ts",
    ];
    const deps = tombstoneDeps({ held });

    deps.mirrorReport = async () => {
      held.push(
        ...(held.includes("src/old.test.ts") ? [] : ["src/old.test.ts"]),
      );
    };
    deps.readAt = async (_repo, path) =>
      path === "src/back.test.ts" ? "it('is back')" : null;
    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(1), commit: "0ld0ld0ld" },
      arrivedAt: 0,
    });
    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: {
        ...chunk(2),
        report: undefined,
        tree: ["src/kept.test.ts", "src/also.test.ts"],
      },
      arrivedAt: 0,
    });

    expect(deps.unmirrored).toEqual([["src/old.test.ts"]]);
  });

  it("rejects with the lost lease, not the report's 503, when another worker took chunk 2/2 before src/gone.test.ts's tombstone", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const lost = new LeaseLost({ id: "7", repo: "re-cinq/lore" });
    const deps = tombstoneDeps({
      report: new Error("utopia answered 503: busy"),
    });
    let pushed = false;

    deps.mirrorReport = async () => {
      pushed = true;
      throw new Error("utopia answered 503: busy");
    };
    const failure = await mirrorOwedPart(
      deps,
      {
        repo: "re-cinq/lore",
        delta: { ...chunk(2), deleted: ["src/gone.test.ts"] },
        arrivedAt: 0,
      },
      () => (pushed ? Promise.reject(lost) : Promise.resolve()),
    ).catch((error: unknown) => error);

    expect({ failure, unmirrored: deps.unmirrored }).toEqual({
      failure: lost,
      unmirrored: [],
    });
  });

  it("still tombstones the guarded src/old.test.ts and keeps chunk 2/2 owed when the ledger cannot be read as the worker mirrors it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({ held: new Error("Connection terminated") });

    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: {
        ...chunk(2),
        deleted: ["src/old.test.ts"],
        guarded: ["src/old.test.ts"],
        tree: ["src/kept.test.ts"],
      },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect({ failure, unmirrored: deps.unmirrored }).toEqual({
      failure: new Error("Connection terminated"),
      unmirrored: [["src/old.test.ts"]],
    });
  });

  it("tombstones src/owed.test.ts, whose tombstone the ledger still owes, when the tree of chunk 2/2 leaves it out", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({ held: ["src/kept.test.ts"] });

    deps.pendingTestTombstones = async () => ["src/owed.test.ts"];
    await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: { ...chunk(2), tree: ["src/kept.test.ts"] },
      arrivedAt: 0,
    });

    expect(deps.unmirrored).toEqual([["src/owed.test.ts"]]);
  });

  it("keeps chunk 2/2 owed and tombstones nothing beyond deleted when the ledger cannot be read as the worker mirrors it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = tombstoneDeps({ held: new Error("Connection terminated") });

    const failure = await mirrorOwedPart(deps, {
      repo: "re-cinq/lore",
      delta: {
        ...chunk(2),
        deleted: ["src/gone.test.ts"],
        tree: ["src/kept.test.ts"],
      },
      arrivedAt: 0,
    }).catch((error: unknown) => error);

    expect({ failure, unmirrored: deps.unmirrored }).toEqual({
      failure: new Error("Connection terminated"),
      unmirrored: [["src/gone.test.ts"]],
    });
  });
});

function tombstoneDeps({
  fails = {},
  held = [],
  report,
}: {
  fails?: Record<string, string>;
  held?: string[] | Error;
  report?: Error;
}) {
  const unmirrored: string[][] = [];
  const deps = {
    unmirrored,
    mirrorReport: async () => {
      if (report) {
        throw report;
      }
    },
    unmirrorTests: async (_repo: string, paths: string[]) => {
      unmirrored.push(paths);
      const status = paths.map((path) => fails[path]).find(Boolean);

      if (status) {
        throw new Error(`utopia answered ${status}: busy`);
      }
    },
    heldPaths: async () =>
      held instanceof Error ? Promise.reject(held) : held,
    pendingTestTombstones: async (_repo: string): Promise<string[]> => [],
    defaultBranchHead: async () => "h".repeat(40),
    readAt: async (
      _repo: string,
      _path: string,
      _commit?: string,
    ): Promise<string | null> => null,
  };

  return deps as typeof deps & IngestDeltaDeps;
}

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
