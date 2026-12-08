import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { OwedPart } from "../../../outbound/utopia/coverage-mirror-parts.js";

const db = vi.hoisted(() => ({
  clock: { now: 0 },
  renewals: [] as number[],
  answers: [] as (number | Error)[],
}));

vi.mock("../../../outbound/utopia/coverage-mirror-parts.js", () => ({
  renewLease: async () => {
    db.renewals.push(db.clock.now);
    const answer = db.answers.shift() ?? 0;

    if (answer instanceof Error) {
      throw answer;
    }
    db.clock.now += answer;

    return true;
  },
}));

import { LeaseUnconfirmed, PartLease, watchedFence } from "./part-lease.js";

const PART = { id: "1", repo: "re-cinq/lore", lease: "pod-a" } as OwedPart;

function leaseAt30s(): PartLease {
  db.clock.now = 0;
  const lease = new PartLease({} as Pool, PART, {
    leaseSeconds: 180,
    confirmAfterMs: 30_000,
    now: () => db.clock.now,
  });

  db.clock.now = 30_000;

  return lease;
}

beforeEach(() => {
  db.renewals = [];
  db.answers = [];
});

describe("the lease of a part a worker mirrors", () => {
  it("lets the write pass only after a second renewal, when the renewal sent at 30 s was answered only at 70 s", async () => {
    const lease = leaseAt30s();

    db.answers = [40_000, 0];
    await lease.fence();

    expect(db.renewals).toEqual([30_000, 70_000]);
  });

  it("stops the write as not confirmed, with SQLSTATE 08006 for a lost connection, after three renewals all answered 40 s late", async () => {
    const lease = leaseAt30s();

    db.answers = [40_000, 40_000, 40_000];
    const failure = await lease.fence().catch((error: unknown) => error);

    expect({
      unconfirmed: failure instanceof LeaseUnconfirmed,
      code: (failure as LeaseUnconfirmed).code,
    }).toEqual({ unconfirmed: true, code: "08006" });
  });

  it("renews nothing for a write at 59 s, when the lease was renewed at 30 s", async () => {
    const lease = leaseAt30s();

    await lease.fence();
    db.clock.now = 59_000;
    await lease.fence();

    expect(db.renewals).toEqual([30_000]);
  });

  it("confirms the lease of a part just claimed before its first write", async () => {
    db.clock.now = 5_000;
    const lease = new PartLease({} as Pool, PART, {
      leaseSeconds: 180,
      confirmAfterMs: 30_000,
      now: () => db.clock.now,
    });

    await lease.fence();

    expect(db.renewals).toEqual([5_000]);
  });

  it("stops the write as not confirmed with SQLSTATE 57P03 when Postgres was gone, and passes the next write once it answers", async () => {
    const lease = leaseAt30s();
    const gone = Object.assign(
      new Error("terminating connection due to administrator command"),
      { code: "57P03" },
    );

    db.answers = [gone];
    const first = await lease.fence().catch((failure: unknown) => failure);
    const next = await lease.fence().then(() => "passed");

    expect({
      unconfirmed: first instanceof LeaseUnconfirmed,
      code: (first as LeaseUnconfirmed).code,
      next,
    }).toEqual({ unconfirmed: true, code: "57P03", next: "passed" });
  });
});

describe("the fence of one send", () => {
  it("throws its first failure again on a later check, though the lease could be renewed by then", async () => {
    const gone = Object.assign(new Error("terminating connection"), {
      code: "57P03",
    });
    let failsLeft = 1;
    const fence = watchedFence(() =>
      failsLeft-- > 0 ? Promise.reject(gone) : Promise.resolve(),
    );

    await fence().catch(() => undefined);
    const later = await fence().then(
      () => "passed",
      (failure: unknown) => failure,
    );

    expect(later).toBe(gone);
  });
});
