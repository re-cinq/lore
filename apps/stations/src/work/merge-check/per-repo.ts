// Runs one repo's work so a failure is logged and answered with a fallback instead of stopping the sweep.

/** Caught per repo on purpose: one repo that cannot be read must not stop the sweep, because the next repo's merge is what unblocks its ingestion. */
export async function caughtPerRepo<T>(
  repoName: string,
  fallback: T,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (err) {
    console.error(`[job] merge-check: error checking ${repoName}:`, err);

    return fallback;
  }
}
