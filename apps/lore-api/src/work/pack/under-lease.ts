import type { LeaseBackend } from "@re-cinq/lore-shared/project/leases/lease-backends.js";

const LEASE_TTL_SECONDS = 300;

export type Leased<Result> = Result | { skipped: "lease held" };

/** Runs the work while holding the lease, or answers that another replica holds it; the lease is released when the work ends, also when it throws. */
export async function underLease<Result>(
  lease: { leases: LeaseBackend; holder: string; key: string },
  work: () => Promise<Result>,
): Promise<Leased<Result>> {
  const held = await lease.leases.acquire(
    lease.key,
    null,
    lease.holder,
    LEASE_TTL_SECONDS,
  );

  if (!held.acquired) {
    return { skipped: "lease held" };
  }

  try {
    return await work();
  } finally {
    await lease.leases.release(lease.key, lease.holder);
  }
}
