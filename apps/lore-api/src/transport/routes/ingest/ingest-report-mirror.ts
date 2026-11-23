import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export interface ReportDelta {
  commit: string;
  report?: unknown;
  deleted?: string[];
}

/** After the graph has a default-branch test report (or straight away, with no graph), Utopia gets its tests at the commit they ran at and loses its deleted test files (see {@link mirrorQuietly}). */
export async function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  const { report, deleted } = delta;
  const commit = ranAt(report, delta.commit);

  if (report !== undefined) {
    await mirrorQuietly(repo, `test report at ${commit}`, () =>
      deps.mirrorReport(repo, { report, commit }),
    );
  }

  if (deleted?.length) {
    await mirrorQuietly(repo, deleted.join(", "), () =>
      deps.unmirrorTests(repo, deleted),
    );
  }
}

const SHA = /^[0-9a-f]{7,40}$/;

/** The commit whose line numbers the report's coverage uses: the one the report names, which can differ from the delta's when it carries no execution evidence, else the delta's. */
function ranAt(report: unknown, deltaCommit: string): string {
  const named = (report as { commit?: unknown } | null | undefined)?.commit;

  return typeof named === "string" && SHA.test(named) ? named : deltaCommit;
}
