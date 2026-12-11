// Starts a repo's graph read lag probe behind a settled default-branch post (re-cinq/lore-security#2957), without holding CI's answer for it.

import type { IngestDeltaDeps } from "./ingest-delta-deps.js";

/** What the route answered the post, and whether its mirror to Utopia failed. */
export interface SettledPost {
  kind: string;
  state: "advanced" | "pending-chunks" | "unrecorded" | "branch";
  /** False when a push or tombstone of the delta to Utopia failed: the ingest still succeeds, but the marker would show while the post's items are missing. */
  mirrored: boolean;
}

/** A doc delta of `lore-ingest.yml` is mirrored before the route answers, so its probe starts here, once every push and tombstone of it landed. A test report of `lore-tests.yml` is only kept as owed here; the coverage mirror worker starts its probe once it sent the report's last part. A chunk that leaves its upload pending and another branch's report start none. */
export function probeLagBehind(
  deps: Pick<IngestDeltaDeps, "probeLag">,
  repo: string,
  { kind, state, mirrored }: SettledPost,
  postedAt: number,
): void {
  if (!mirrored || kind === "test-report" || state === "pending-chunks") {
    return;
  }

  if (state === "branch") {
    return;
  }

  void deps.probeLag?.({ repo, trigger: "lore-ingest", postedAt });
}
