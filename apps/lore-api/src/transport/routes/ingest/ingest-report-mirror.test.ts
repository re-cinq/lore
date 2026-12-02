import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { recordUtopiaMirrorFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import { mirrorReportDelta, type ReportDelta } from "./ingest-report-mirror.js";
import { queuedMirrorsDone } from "../../../work/utopia/mirror-queue.js";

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
    mirrorReportDelta(
      { mirrorReport: async () => undefined } as unknown as IngestDeltaDeps,
      "re-cinq/lore",
      { commit: COMMIT, seq: 4, total: 4 },
    );
    await queuedMirrorsDone("re-cinq/lore");

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 4/4: 0 tests, mirrored in 0s",
    ]);
  });

  it("says the mirror of chunk 1/1 failed when it rejected with null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await logOf(() => Promise.reject(null), {}, [0, 0])).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 1/1: 2 tests, mirror failed after 0s: null",
    ]);
  });

  it("says the mirror of chunk 1/1 failed when it threw undefined before returning a promise", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const throwsAtOnce = (() => {
      throw undefined;
    }) as unknown as IngestDeltaDeps["mirrorReport"];

    expect(await logOf(throwsAtOnce, {}, [0, 0])).toEqual([
      "[ingest-delta] test-report re-cinq/lore@5acefde73 chunk 1/1: 2 tests, mirror failed after 0s: undefined",
    ]);
  });

  it("says the mirror of chunk 3/3 failed after 12s with Utopia's reason", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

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

  [0, ...times].forEach((time) => clock.mockReturnValueOnce(time));
  mirrorReportDelta(
    { mirrorReport } as unknown as IngestDeltaDeps,
    "re-cinq/lore",
    { commit: COMMIT, report: { tests: TESTS, results: [] }, ...part },
  );
  await queuedMirrorsDone("re-cinq/lore");

  return logged.mock.calls.map(([line]) => String(line));
}

describe("the mirror of a test-report chunk, behind the request", () => {
  it("returns before the mirror of chunk 1/2 has finished, which runs once let go", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const mirror = heldMirror();

    mirrorReportDelta(deltaDeps(mirror.run), "re-cinq/lore", chunk(1));
    const beforeLetGo = mirror.finished;

    mirror.letGo();
    await queuedMirrorsDone("re-cinq/lore");

    expect({ beforeLetGo, after: mirror.finished }).toEqual({
      beforeLetGo: false,
      after: true,
    });
  });

  it("starts the mirror of chunk 2/2 only after chunk 1/2's finished", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const order: string[] = [];
    const first = heldMirror();
    const deps = deltaDeps(async (_repo, { part }) => {
      order.push(`start ${part?.seq}`);
      await (part?.seq === 1 ? first.run() : Promise.resolve());
      order.push(`end ${part?.seq}`);
    });

    mirrorReportDelta(deps, "re-cinq/lore", chunk(1));
    mirrorReportDelta(deps, "re-cinq/lore", chunk(2));
    await Promise.resolve();
    first.letGo();
    await queuedMirrorsDone("re-cinq/lore");

    expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
  });

  it("counts a mirror of chunk 1/2 that failed as a mirror failure of re-cinq/lore and still mirrors chunk 2/2", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const mirrored: number[] = [];
    const deps = deltaDeps(async (_repo, { part }) => {
      enforceTrue(part?.seq !== 1, Error, "fetch failed");
      mirrored.push(part?.seq ?? 0);
    });

    mirrorReportDelta(deps, "re-cinq/lore", chunk(1));
    mirrorReportDelta(deps, "re-cinq/lore", chunk(2));
    await queuedMirrorsDone("re-cinq/lore");

    expect({
      counted: vi.mocked(recordUtopiaMirrorFailure).mock.calls,
      mirrored,
    }).toEqual({ counted: [["re-cinq/lore"]], mirrored: [2] });
  });
});

describe("a test-report chunk that deletes test files", () => {
  it("is answered only once its mirror and the tombstone of src/gone.test.ts ran", async () => {
    const unmirrored: string[][] = [];

    const answeredBeforeMirror = await answeredBeforeItsMirror(
      { deleted: ["src/gone.test.ts"] },
      async (_repo: string, paths: string[]) => {
        unmirrored.push(paths);
      },
    );

    expect({ answeredBeforeMirror, unmirrored }).toEqual({
      answeredBeforeMirror: false,
      unmirrored: [["src/gone.test.ts"]],
    });
  });

  it("is answered only once its mirror ran when src/gone.test.ts is only a guarded deletion", async () => {
    const answeredBeforeMirror = await answeredBeforeItsMirror(
      { guarded: ["src/gone.test.ts"] },
      async () => undefined,
    );

    expect(answeredBeforeMirror).toBe(false);
  });
});

describe("the time a test-report chunk arrived", () => {
  it("is handed to the mirror of chunk 2 as the time its request came, not the time its queued mirror started", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const first = heldMirror();
    const arrivals: (number | undefined)[] = [];
    const deps = deltaDeps(async (_repo, { part, arrivedAt }) => {
      arrivals.push(arrivedAt);
      await (part?.seq === 1 ? first.run() : Promise.resolve());
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);

    mirrorReportDelta(deps, "re-cinq/lore", chunk(1));
    mirrorReportDelta(deps, "re-cinq/lore", chunk(2));
    clock.mockReturnValue(900_000);
    first.letGo();
    await queuedMirrorsDone("re-cinq/lore");

    expect(arrivals).toEqual([1_000, 1_000]);
  });
});

async function answeredBeforeItsMirror(
  gone: Pick<ReportDelta, "deleted" | "guarded">,
  unmirrorTests: (repo: string, paths: string[]) => Promise<void>,
): Promise<boolean> {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const mirror = heldMirror();
  const deps = {
    mirrorReport: mirror.run,
    unmirrorTests,
  } as unknown as IngestDeltaDeps;
  let answered = false;

  const request = mirrorReportDelta(deps, "re-cinq/lore", {
    ...chunk(1),
    ...gone,
  }).then(() => (answered = true));

  await new Promise((resolve) => setTimeout(resolve, 0));
  const answeredBeforeMirror = answered;

  mirror.letGo();
  await request;

  return answeredBeforeMirror;
}

function chunk(seq: number) {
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

function heldMirror() {
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const state = {
    finished: false,
    letGo: () => letGo(),
    run: async () => {
      await held;
      state.finished = true;
    },
  };

  return state;
}
