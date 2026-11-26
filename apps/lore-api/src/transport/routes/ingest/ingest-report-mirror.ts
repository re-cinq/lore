import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export interface ReportDelta {
  commit: string;
  report?: unknown;
  deleted?: string[];
  /** The part of a report too large for one request; absent = 1 of 1. */
  seq?: number;
  total?: number;
}

/** After the graph has a default-branch test report (or straight away, with no graph), Utopia gets its tests at the commit they ran at and loses its deleted test files (see {@link mirrorQuietly}). */
export async function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  const { report, deleted } = delta;
  const commit = ranAt(report, delta.commit);
  const part = partOf(delta);

  if (report !== undefined || part) {
    await mirrorQuietly(repo, `test report at ${commit}`, () =>
      deps.mirrorReport(repo, { report, commit, ...(part ? { part } : {}) }),
    );
  }

  if (deleted?.length) {
    await mirrorQuietly(repo, deleted.join(", "), () =>
      deps.unmirrorTests(repo, deleted),
    );
  }
}

/** A part of a report sent in several, so the mirror publishes its coverage commit only after the last one; none for a report sent whole. */
function partOf({ seq, total }: ReportDelta) {
  return total !== undefined && total > 1
    ? { seq: seq ?? 1, total }
    : undefined;
}

const SHA = /^[0-9a-f]{7,40}$/;

/** The commit whose line numbers the report's coverage uses: the one the report names, which can differ from the delta's when it carries no execution evidence, else the delta's. */
function ranAt(report: unknown, deltaCommit: string): string {
  const named = (report as { commit?: unknown } | null | undefined)?.commit;

  return typeof named === "string" && SHA.test(named) ? named : deltaCommit;
}
