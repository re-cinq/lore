import type { LeaseBackend } from "@re-cinq/lore-shared/project/leases/lease-backends.js";
import {
  applyPack,
  type PackApplyResult,
  type PackDeps,
} from "./apply-pack.js";
import { underLease, type Leased } from "./under-lease.js";

export const PACK_SYNC_LEASE = "pack-sync";

export type PackSyncResult = Leased<PackApplyResult>;

/** One replica at a time applies the pack: every replica gets the same push, boots at the same time and ticks on its own schedule. */
export function syncPack(
  deps: PackDeps,
  leases: LeaseBackend,
  holder: string,
): Promise<PackSyncResult> {
  return underLease({ leases, holder, key: PACK_SYNC_LEASE }, () =>
    applyPack(deps),
  );
}
