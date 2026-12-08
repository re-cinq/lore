import { errorMessage } from "@re-cinq/lore-shared";
import { recordUtopiaMirrorFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import { isFenceFailure } from "./test-coverage/part-lease.js";

/** A mirror that fails is logged and counted and never fails the ingest: the graph is the source the checks read, the mirror is a copy. A fence of the coverage mirror worker that failed, its lease lost or not confirmed, is no failure of the mirror: it stops the worker's send. */
export async function mirrorQuietly(
  repo: string,
  path: string,
  mirror: () => Promise<void>,
): Promise<void> {
  try {
    await mirror();
  } catch (error) {
    if (isFenceFailure(error)) {
      throw error;
    }
    console.error(`[utopia-mirror] ${repo} ${path}: ${errorMessage(error)}`);
    recordUtopiaMirrorFailure(repo);
  }
}
