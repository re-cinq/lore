// The lease a worker holds on the part it mirrors, and the fence its writes pass: once another worker took the part, this one writes nothing more for it, neither to Utopia nor to the coverage ledger.

import type { Pool } from "pg";
import { errorMessage } from "@re-cinq/lore-shared";
import {
  renewLease,
  type OwedPart,
} from "../../../outbound/utopia/coverage-mirror-parts.js";

/** A lease outlives a pod that stopped mid-part by at most this, and is renewed every minute while the part is mirrored. */
export const PART_LEASE_SECONDS = 180;
const LEASE_RENEW_MS = 60_000;
/** A write of a part's mirror first renews a lease last renewed this long ago, so it starts with at least 150 s of the lease ahead of it. */
const LEASE_CONFIRM_MS = 30_000;
/** A fence whose renewals were all answered too late gives up after this many. */
const CONFIRM_TRIES = 3;

/** Thrown by a fence once another worker holds the part: the part is that worker's to send, give up or delete. */
export class LeaseLost extends Error {
  constructor(part: Pick<OwedPart, "id" | "repo">) {
    super(`another worker holds the lease of ${part.repo} part ${part.id}`);
    this.name = "LeaseLost";
  }
}

export function isLeaseLost(failure: unknown): failure is LeaseLost {
  return failure instanceof LeaseLost;
}

/** A renewal answered too late every time is taken as a connection that failed. */
const CONNECTION_FAILURE = "08006";

/** Thrown by a fence whose renewal failed, Postgres gone for a moment or every answer too late: the part stays owed and is sent again as a database failure, by the renewal's SQLSTATE, or 08006 when it has none. */
export class LeaseUnconfirmed extends Error {
  readonly code: string;

  constructor(cause: unknown) {
    super(`lease not confirmed: ${errorMessage(cause)}`, { cause });
    this.name = "LeaseUnconfirmed";
    this.code =
      (cause as { code?: string } | null | undefined)?.code ??
      CONNECTION_FAILURE;
  }
}

/** A failure of the fence itself, which stops the send rather than counting as a failed mirror. */
export function isFenceFailure(failure: unknown): boolean {
  return failure instanceof LeaseLost || failure instanceof LeaseUnconfirmed;
}

/** A fence that keeps its first failure and throws it again on every later check of the send, so a send whose fence failed once never passes, and a caller that turns a write's failures into text still throws the fence's own, with its SQLSTATE, at its next check. */
export function watchedFence(fence: Fence): Fence {
  let first: { failure: unknown } | undefined;

  return async () => {
    if (first) {
      throw first.failure;
    }

    try {
      await fence();
    } catch (failure) {
      first = { failure };
      throw failure;
    }
  };
}

/** Passed before each write of a part's mirror; throws {@link LeaseLost} once the part is another worker's, {@link LeaseUnconfirmed} when the lease could not be renewed. */
export type Fence = () => Promise<void>;

/** The fence of a mirror no worker leases, such as the backfill's. */
export const NO_FENCE: Fence = () => Promise.resolve();

export interface LeaseTerms {
  leaseSeconds: number;
  /** A fence renews the lease when it was last renewed this long ago, so a write starts with most of the lease still ahead of it. */
  confirmAfterMs: number;
  now(): number;
}

/** The lease of a part just claimed, confirmed again before its first write, as the claim's answer may have come late. A renewal that finds another owner, or none, marks the lease lost for good. */
export class PartLease {
  private renewedAt: number;
  private lost = false;

  constructor(
    private readonly pool: Pool,
    private readonly part: OwedPart,
    private readonly terms: LeaseTerms,
  ) {
    this.renewedAt = terms.now() - terms.confirmAfterMs;
  }

  /** Renews the lease; throws {@link LeaseLost} when it renewed no row, since another worker holds the part. The lease counts as renewed when the renewal was sent, so an answer that came late leaves less of the lease than it seems. */
  async renew(): Promise<void> {
    const sentAt = this.terms.now();

    if (!this.lost && (await this.renewed())) {
      this.renewedAt = sentAt;

      return;
    }
    this.lost = true;
    throw new LeaseLost(this.part);
  }

  /** A write passes once a renewal was answered in time: one answered so late that the lease it renewed is already old is sent again. */
  readonly fence: Fence = async () => {
    for (let tries = 0; this.lost || this.stale(); tries += 1) {
      await (tries < CONFIRM_TRIES ? this.renew() : answeredTooLate());
    }
  };

  private stale(): boolean {
    return this.terms.now() - this.renewedAt >= this.terms.confirmAfterMs;
  }

  private async renewed(): Promise<boolean> {
    try {
      return await renewLease(this.pool, this.part, this.terms.leaseSeconds);
    } catch (failure) {
      throw new LeaseUnconfirmed(failure);
    }
  }
}

function answeredTooLate(): Promise<never> {
  return Promise.reject(
    new LeaseUnconfirmed(new Error("every renewal answered too late")),
  );
}

/** A part's lease, renewed every minute until `stop` while the part is mirrored; a renewal that fails, or finds the lease lost, is handed to `renewFailed`. */
export function heldLease(
  pool: Pool,
  part: OwedPart,
  clock: { now(): number },
  renewFailed: (failure: unknown) => void,
): { fence: Fence; stop(): void } {
  const lease = new PartLease(pool, part, {
    leaseSeconds: PART_LEASE_SECONDS,
    confirmAfterMs: LEASE_CONFIRM_MS,
    now: () => clock.now(),
  });
  const renewal = setInterval(() => {
    lease.renew().catch(renewFailed);
  }, LEASE_RENEW_MS);

  renewal.unref();

  return { fence: lease.fence, stop: () => clearInterval(renewal) };
}

/** The parts this process mirrored but could not delete: taken again next, with no other worker's attempt between, each is only deleted, neither sent nor given up, however long ago CI sent it. A part another worker took meanwhile may have begun its report anew, so it is sent again. */
export class LandedParts {
  private readonly attempts = new Map<string, number>();

  has(part: OwedPart): boolean {
    return this.attempts.get(part.id) === part.attempts - 1;
  }

  add(part: OwedPart): void {
    this.attempts.set(part.id, part.attempts);
  }

  delete(part: OwedPart): void {
    this.attempts.delete(part.id);
  }
}
