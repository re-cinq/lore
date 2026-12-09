import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type {
  OwedDelta,
  OwedPart,
} from "../../../outbound/utopia/coverage-mirror-parts.js";
import { LandedParts, LeaseUnconfirmed, type Fence } from "./part-lease.js";

const outbox = vi.hoisted(() => ({
  clock: { now: 0 },
  rows: [] as {
    id: string;
    repo: string;
    delta: OwedDelta;
    attempts: number;
    dueAt: number;
    lease: string | null;
    leasedUntil: number;
  }[],
  sealed: [] as { repo: string; commit: string; upload?: string }[],
  owingSweep: [] as string[],
  finished: [] as string[],
  failDone: false,
  failFinish: [] as string[],
  renewed: 0,
  owed: [] as { repo: string; parts: number; oldestSeconds: number }[],
}));

vi.mock("../../../outbound/utopia/coverage-mirror-parts.js", () => ({
  claimOwedPart: async (_pool: unknown, lease: string, seconds: number) => {
    const heads = outbox.rows.filter(
      (row) =>
        outbox.rows.find((each) => each.repo === row.repo)?.id === row.id,
    );
    const row = heads.find(
      (head) =>
        head.dueAt <= outbox.clock.now &&
        (head.lease === null || head.leasedUntil < outbox.clock.now),
    );

    if (!row) {
      return null;
    }
    Object.assign(row, {
      lease,
      leasedUntil: outbox.clock.now + seconds * 1000,
      attempts: row.attempts + 1,
    });

    return { ...row, arrivedAt: 0, lease };
  },
  renewLease: async (_pool: unknown, part: OwedPart, seconds: number) => {
    outbox.renewed += 1;
    const row = outbox.rows.find(
      (each) => each.id === part.id && each.lease === part.lease,
    );

    Object.assign(row ?? {}, {
      leasedUntil: outbox.clock.now + seconds * 1000,
    });

    return row !== undefined;
  },
  partDone: async (_pool: unknown, part: OwedPart) => {
    if (outbox.failDone) {
      throw Object.assign(new Error("Connection terminated"), {
        code: "08006",
      });
    }
    outbox.rows = outbox.rows.filter(
      (row) => !(row.id === part.id && row.lease === part.lease),
    );
  },
  partOwedAgain: async (
    _pool: unknown,
    part: OwedPart,
    { waitSeconds }: { waitSeconds: number },
  ) => {
    const row = outbox.rows.find((each) => each.id === part.id);

    Object.assign(row ?? {}, {
      lease: null,
      dueAt: outbox.clock.now + waitSeconds * 1000,
    });
  },
  owesParts: async (_pool: unknown, repo: string) =>
    outbox.rows.some((row) => row.repo.toLowerCase() === repo.toLowerCase()),
  owedByRepo: async () => outbox.owed,
}));

vi.mock("../../../outbound/utopia/coverage-baseline.js", () => ({
  sealedReports: async () => outbox.sealed,
  coverageLedger: (
    _pool: unknown,
    repo: string,
    commit: string,
    { upload }: { upload?: string } = {},
  ) => ({
    finish: async () => {
      enforceTrue(
        !outbox.failFinish.includes(commit),
        Error,
        "deadlock detected",
      );
      outbox.finished.push(`${repo}@${commit}${upload ? `~${upload}` : ""}`);
    },
  }),
}));

vi.mock("../../../outbound/utopia/pushed-items.js", () => ({
  reposOwingSweep: async () => outbox.owingSweep,
}));

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  observeCoverageOwed: vi.fn(),
  recordCoverageMirrorRetry: vi.fn(),
  recordUtopiaMirrorFailure: vi.fn(),
}));

import {
  observeCoverageOwed,
  recordCoverageMirrorRetry,
  recordUtopiaMirrorFailure,
} from "@re-cinq/lore-shared/otel/metrics.js";
import {
  COVERAGE_MIRROR_INTERVAL_MS,
  coverageMirrorPass,
  drainOwedParts,
  startCoverageMirrorWorker,
  SweepBackoff,
  type CoverageMirrorSeams,
} from "./coverage-mirror-worker.js";

const pool = {} as Pool;
const C = "c".repeat(40);

function owe(repo: string, seq: number, total = 2): void {
  outbox.rows.push({
    id: String(outbox.rows.length + 1),
    repo,
    delta: { commit: C, seq, total },
    attempts: 0,
    dueAt: 0,
    lease: null,
    leasedUntil: 0,
  });
}

const withdrawn: string[] = [];

function seams(
  mirror: (part: OwedPart, fence: Fence) => Promise<void>,
  paySweep: (repo: string) => Promise<void> = async () => undefined,
): CoverageMirrorSeams {
  return {
    mirror,
    paySweep,
    withdraw: async (part) => {
      withdrawn.push(`${part.repo} ${part.delta.seq}`);
    },
    now: () => outbox.clock.now,
  };
}

const sentParts: string[] = [];
const recordSend = async (part: OwedPart) => {
  sentParts.push(`${part.repo} ${part.delta.seq}`);
};

beforeEach(() => {
  outbox.clock.now = 0;
  outbox.rows = [];
  outbox.sealed = [];
  outbox.finished = [];
  outbox.owingSweep = [];
  outbox.failDone = false;
  outbox.failFinish = [];
  outbox.renewed = 0;
  outbox.owed = [];
  sentParts.length = 0;
  withdrawn.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(recordCoverageMirrorRetry).mockClear();
  vi.mocked(recordUtopiaMirrorFailure).mockClear();
});

describe("the coverage mirror worker", () => {
  it("mirrors parts 1 and 2 of re-cinq/lore's report in the order CI sent them and owes none after", async () => {
    owe("re-cinq/lore", 1);
    owe("re-cinq/lore", 2);

    await drainOwedParts(pool, seams(recordSend), "pod-a");

    expect({ sentParts, owed: outbox.rows.length }).toEqual({
      sentParts: ["re-cinq/lore 1", "re-cinq/lore 2"],
      owed: 0,
    });
  });

  it("keeps part 1 owed after fetch failed, part 2 waiting behind it, and sends both once the 30 s wait ran out", async () => {
    owe("re-cinq/lore", 1);
    owe("re-cinq/lore", 2);
    let failures = 1;
    const flaky = seams(async (part) => {
      sentParts.push(`${part.repo} ${part.delta.seq}`);

      enforceTrue(failures-- <= 0, Error, "fetch failed");
    });

    await drainOwedParts(pool, flaky, "pod-a");
    const afterFailure = [...sentParts];

    outbox.clock.now = 30_000;
    await drainOwedParts(pool, flaky, "pod-a");

    expect({ afterFailure, sentParts }).toEqual({
      afterFailure: ["re-cinq/lore 1"],
      sentParts: ["re-cinq/lore 1", "re-cinq/lore 1", "re-cinq/lore 2"],
    });
  });

  it("does not send part 1 again 29 s after fetch failed", async () => {
    owe("re-cinq/lore", 1);
    const failing = seams(async (part) => {
      sentParts.push(`${part.repo} ${part.delta.seq}`);
      throw new Error("fetch failed");
    });

    await drainOwedParts(pool, failing, "pod-a");
    outbox.clock.now = 29_000;
    await drainOwedParts(pool, failing, "pod-a");

    expect(sentParts).toEqual(["re-cinq/lore 1"]);
  });

  it("counts re-cinq/lore's part owed again after Utopia answered 503 under busy", async () => {
    owe("re-cinq/lore", 1);

    await drainOwedParts(
      pool,
      seams(async () => {
        throw new Error("1 of 2 items failed: x: utopia answered 503: busy");
      }),
      "pod-a",
    );

    expect(vi.mocked(recordCoverageMirrorRetry).mock.calls).toEqual([
      ["re-cinq/lore", "busy"],
    ]);
  });

  it("gives up part 1 that Utopia refused with 400, counts it as a failed mirror of re-cinq/lore and mirrors part 2", async () => {
    owe("re-cinq/lore", 1);
    owe("re-cinq/lore", 2);

    await drainOwedParts(
      pool,
      seams(async (part) => {
        sentParts.push(`${part.repo} ${part.delta.seq}`);

        enforceTrue(
          part.delta.seq !== 1,
          Error,
          "1 of 1 items failed: x: utopia answered 400: bad",
        );
      }),
      "pod-a",
    );

    expect({
      sentParts,
      counted: vi.mocked(recordUtopiaMirrorFailure).mock.calls,
    }).toEqual({
      sentParts: ["re-cinq/lore 1", "re-cinq/lore 2"],
      counted: [["re-cinq/lore"]],
    });
  });

  it("mirrors re-cinq/docs's part while re-cinq/lore's part 1 waits to be sent again", async () => {
    owe("re-cinq/lore", 1);
    owe("re-cinq/lore", 2);
    owe("re-cinq/docs", 1, 1);

    await drainOwedParts(
      pool,
      seams(async (part) => {
        sentParts.push(`${part.repo} ${part.delta.seq}`);

        enforceTrue(part.repo !== "re-cinq/lore", Error, "fetch failed");
      }),
      "pod-a",
    );

    expect(sentParts).toEqual(["re-cinq/lore 1", "re-cinq/docs 1"]);
  });

  it("gives up part 1 of re-cinq/lore taken again a day after CI sent it without sending it, and withdraws its report", async () => {
    owe("re-cinq/lore", 1);
    outbox.rows[0].attempts = 1;
    outbox.clock.now = 24 * 60 * 60_000;

    await drainOwedParts(pool, seams(recordSend), "pod-a");

    expect({ sentParts, withdrawn, owed: outbox.rows.length }).toEqual({
      sentParts: [],
      withdrawn: ["re-cinq/lore 1"],
      owed: 0,
    });
  });

  it("counts no failed send for re-cinq/lore's part 1 that landed but could not be deleted, and leaves it to be sent again once its lease ran out", async () => {
    owe("re-cinq/lore", 1, 1);
    outbox.failDone = true;

    await drainOwedParts(pool, seams(recordSend), "pod-a");

    expect({
      retries: vi.mocked(recordCoverageMirrorRetry).mock.calls.length,
      failures: vi.mocked(recordUtopiaMirrorFailure).mock.calls.length,
      owed: outbox.rows.map((row) => row.lease),
    }).toEqual({ retries: 0, failures: 0, owed: ["pod-a"] });
  });

  it("goes on to re-cinq/docs's part when withdrawing re-cinq/lore's day-old part 1 failed, and keeps that part leased", async () => {
    owe("re-cinq/lore", 1);
    owe("re-cinq/docs", 1, 1);
    outbox.rows[0].attempts = 1;
    outbox.clock.now = 24 * 60 * 60_000;
    const failingWithdraw = {
      ...seams(recordSend),
      withdraw: async () => {
        throw new Error("Connection terminated");
      },
    };

    await drainOwedParts(pool, failingWithdraw, "pod-a");

    expect({
      sentParts,
      held: outbox.rows.map((row) => `${row.repo} ${row.lease}`),
    }).toEqual({
      sentParts: ["re-cinq/docs 1"],
      held: ["re-cinq/lore pod-a"],
    });
  });

  it("renews the lease of re-cinq/lore's part every 60 s while it is sent", async () => {
    vi.useFakeTimers();
    owe("re-cinq/lore", 1, 1);
    let land = () => undefined as void;
    const sending = drainOwedParts(
      pool,
      seams(() => new Promise<void>((resolve) => (land = resolve))),
      "pod-a",
    );

    await vi.advanceTimersByTimeAsync(150_000);
    land();
    await sending;
    await vi.advanceTimersByTimeAsync(120_000);

    expect(outbox.renewed).toBe(2);
  });

  it("deletes re-cinq/lore's part 1 that landed but could not be deleted when it is taken again a day later, without sending it again or withdrawing its report", async () => {
    owe("re-cinq/lore", 1, 1);
    const landed = new LandedParts();

    outbox.failDone = true;
    await drainOwedParts(pool, seams(recordSend), "pod-a", landed);
    outbox.failDone = false;
    outbox.clock.now = 24 * 60 * 60_000;
    await drainOwedParts(pool, seams(recordSend), "pod-a", landed);

    expect({ sentParts, withdrawn, owed: outbox.rows.length }).toEqual({
      sentParts: ["re-cinq/lore 1"],
      withdrawn: [],
      owed: 0,
    });
  });

  it("sends re-cinq/lore's part 1 again when pod b took it between pod a's send that landed and pod a taking it again", async () => {
    owe("re-cinq/lore", 1, 1);
    const landed = new LandedParts();

    outbox.failDone = true;
    await drainOwedParts(pool, seams(recordSend), "pod-a", landed);
    outbox.failDone = false;
    outbox.rows[0].attempts += 1;
    outbox.clock.now = 200_000;
    await drainOwedParts(pool, seams(recordSend), "pod-a", landed);

    expect({ sentParts, owed: outbox.rows.length }).toEqual({
      sentParts: ["re-cinq/lore 1", "re-cinq/lore 1"],
      owed: 0,
    });
  });

  it("keeps re-cinq/lore's part 1 owed and counts a database retry when its lease could not be renewed while Postgres was gone", async () => {
    owe("re-cinq/lore", 1, 1);

    await drainOwedParts(
      pool,
      seams(async () => {
        throw new LeaseUnconfirmed(
          Object.assign(new Error("terminating connection"), {
            code: "57P03",
          }),
        );
      }),
      "pod-a",
    );

    expect({
      owed: outbox.rows.map((row) => row.dueAt),
      retries: vi.mocked(recordCoverageMirrorRetry).mock.calls,
    }).toEqual({ owed: [30_000], retries: [["re-cinq/lore", "database"]] });
  });

  it("writes nothing more for re-cinq/lore's part 1 once pod a, paused past its lease mid-send, finds that pod b took and mirrored it", async () => {
    owe("re-cinq/lore", 1, 1);
    const writes: string[] = [];
    let resume = () => undefined as void;
    const podA = drainOwedParts(
      pool,
      seams(async (_part, fence) => {
        await new Promise<void>((resolve) => (resume = resolve));
        await fence();
        writes.push("pod-a");
      }),
      "pod-a",
    );

    await Promise.resolve();
    outbox.clock.now = 181_000;
    await drainOwedParts(
      pool,
      seams(async (_part, fence) => {
        await fence();
        writes.push("pod-b");
      }),
      "pod-b",
    );
    resume();
    await podA;

    expect({
      writes,
      owed: outbox.rows.length,
      retries: vi.mocked(recordCoverageMirrorRetry).mock.calls.length,
      failures: vi.mocked(recordUtopiaMirrorFailure).mock.calls.length,
    }).toEqual({ writes: ["pod-b"], owed: 0, retries: 0, failures: 0 });
  });

  it("stops pod a at its next write once a renewal found pod b holding re-cinq/lore's part 1, and leaves the part to pod b", async () => {
    vi.useFakeTimers();
    owe("re-cinq/lore", 1, 1);
    const writes: string[] = [];
    let resume = () => undefined as void;
    const podA = drainOwedParts(
      pool,
      seams(async (_part, fence) => {
        await new Promise<void>((resolve) => (resume = resolve));
        await fence();
        writes.push("pod-a");
      }),
      "pod-a",
    );

    await vi.advanceTimersByTimeAsync(0);
    outbox.rows[0].lease = "pod-b";
    await vi.advanceTimersByTimeAsync(60_000);
    resume();
    await podA;

    expect({ writes, held: outbox.rows.map((row) => row.lease) }).toEqual({
      writes: [],
      held: ["pod-b"],
    });
  });

  it("lets pod b take part 1 only once the lease of pod a, which stopped mid-send, ran out", async () => {
    owe("re-cinq/lore", 1, 1);
    void drainOwedParts(
      pool,
      seams(() => new Promise<void>(() => undefined)),
      "pod-a",
    );

    await Promise.resolve();
    outbox.clock.now = 179_000;
    await drainOwedParts(pool, seams(recordSend), "pod-b");
    const beforeLeaseRanOut = [...sentParts];

    outbox.clock.now = 181_000;
    await drainOwedParts(pool, seams(recordSend), "pod-b");

    expect({ beforeLeaseRanOut, sentParts, owed: outbox.rows.length }).toEqual({
      beforeLeaseRanOut: [],
      sentParts: ["re-cinq/lore 1"],
      owed: 0,
    });
  });
});

describe("a sweep a repo owes without a sealed report", () => {
  it("is paid for re-cinq/lore once it owes no part", async () => {
    outbox.owingSweep = ["re-cinq/lore"];
    const paid: string[] = [];

    await coverageMirrorPass(
      pool,
      seams(recordSend, async (repo) => {
        paid.push(repo);
      }),
    );

    expect(paid).toEqual(["re-cinq/lore"]);
  });
});

describe("a report the coverage mirror sealed while a sweep was owed", () => {
  it("is finished once re-cinq/lore owes no part, after its owed sweep was paid", async () => {
    outbox.sealed = [{ repo: "re-cinq/lore", commit: C }];
    const order: string[] = [];

    await coverageMirrorPass(
      pool,
      seams(recordSend, async (repo) => {
        order.push(`sweep ${repo}`);
      }),
    );

    expect({ order, finished: outbox.finished }).toEqual({
      order: ["sweep re-cinq/lore"],
      finished: [`re-cinq/lore@${C}`],
    });
  });

  it("finishes re-cinq/lore's sealed reports of uploads run-a and run-b at the same commit each by its own upload", async () => {
    outbox.sealed = [
      { repo: "re-cinq/lore", commit: C, upload: "run-a" },
      { repo: "re-cinq/lore", commit: C, upload: "run-b" },
    ];

    await coverageMirrorPass(pool, seams(recordSend));

    expect(outbox.finished).toEqual([
      `re-cinq/lore@${C}~run-a`,
      `re-cinq/lore@${C}~run-b`,
    ]);
  });

  it("stays sealed while re-cinq/lore still owes a part that waits to be sent again", async () => {
    outbox.sealed = [{ repo: "re-cinq/lore", commit: C }];
    owe("re-cinq/lore", 1, 1);

    await coverageMirrorPass(
      pool,
      seams(async () => {
        throw new Error("fetch failed");
      }),
    );

    expect(outbox.finished).toEqual([]);
  });

  it("pays one sweep for re-cinq/lore when it owes the sweep as re-cinq/Lore and holds a sealed report as re-cinq/lore", async () => {
    outbox.owingSweep = ["re-cinq/Lore"];
    outbox.sealed = [{ repo: "re-cinq/lore", commit: C }];
    const paid: string[] = [];

    await coverageMirrorPass(
      pool,
      seams(recordSend, async (repo) => {
        paid.push(repo);
      }),
    );

    expect({ paid, finished: outbox.finished }).toEqual({
      paid: ["re-cinq/Lore"],
      finished: [`re-cinq/Lore@${C}`],
    });
  });

  it("publishes re-cinq/lore's sealed report ddd… when its sealed report ccc… could not be finished", async () => {
    const D = "d".repeat(40);

    outbox.sealed = [
      { repo: "re-cinq/lore", commit: C },
      { repo: "re-cinq/lore", commit: D },
    ];
    outbox.failFinish = [C];

    await coverageMirrorPass(pool, seams(recordSend));

    expect(outbox.finished).toEqual([`re-cinq/lore@${D}`]);
  });

  it("stays sealed when the owed sweep failed, and tries the sweep again only 30 s later", async () => {
    outbox.sealed = [{ repo: "re-cinq/lore", commit: C }];
    const sweeps = new SweepBackoff();
    const tries: number[] = [];
    const failingSweep = seams(recordSend, async () => {
      tries.push(outbox.clock.now);
      throw new Error("The operation was aborted due to timeout");
    });

    await coverageMirrorPass(pool, failingSweep, sweeps);
    outbox.clock.now = 29_000;
    await coverageMirrorPass(pool, failingSweep, sweeps);
    outbox.clock.now = 30_000;
    await coverageMirrorPass(pool, failingSweep, sweeps);

    expect({ tries, finished: outbox.finished }).toEqual({
      tries: [0, 30_000],
      finished: [],
    });
  });
});

describe("the timed coverage mirror worker", () => {
  it("runs no second pass while re-cinq/lore's part is still being sent, and none after it was stopped", async () => {
    vi.useFakeTimers();
    owe("re-cinq/lore", 1, 1);
    let sends = 0;
    const stop = startCoverageMirrorWorker(
      () => pool,
      seams(() => {
        sends += 1;

        return new Promise<void>(() => undefined);
      }),
    );

    await vi.advanceTimersByTimeAsync(COVERAGE_MIRROR_INTERVAL_MS * 3);
    const whileSending = sends;

    stop();
    outbox.rows = [];
    owe("re-cinq/docs", 1, 1);
    await vi.advanceTimersByTimeAsync(COVERAGE_MIRROR_INTERVAL_MS * 3);

    expect({ whileSending, sends }).toEqual({ whileSending: 1, sends: 1 });
  });

  it("feeds the owed-parts gauges with the parts each repo owes and the age of its oldest", async () => {
    outbox.owed = [{ repo: "re-cinq/lore", parts: 3, oldestSeconds: 90 }];
    const stop = startCoverageMirrorWorker(() => pool, seams(recordSend));
    const read = vi.mocked(observeCoverageOwed).mock.calls.at(-1)?.[0];

    stop();

    expect(await read?.()).toEqual([
      { repo: "re-cinq/lore", parts: 3, oldestSeconds: 90 },
    ]);
  });
});
