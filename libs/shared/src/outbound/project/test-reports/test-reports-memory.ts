import {
  completedReportOf,
  evidenceWithHistory,
  filesNoneRan,
  fileRunOf,
  reportWithHistory,
  type EvidenceReport,
} from "./report-history.js";
import {
  REPORT_HISTORY_DEPTH,
  type NewTestReport,
  type TestReportRow,
  type TestReportsRepository,
} from "./test-reports-port.js";

function newestFirst(a: TestReportRow, b: TestReportRow): number {
  return (
    b.receivedAt.getTime() - a.receivedAt.getTime() ||
    Number(b.id) - Number(a.id)
  );
}

/** In-memory {@link TestReportsRepository} with the Pg contract: one row per (repo, commit), newest receivedAt wins per branch. Inject `now` for deterministic ordering. */
export class InMemoryTestReports implements TestReportsRepository {
  // eslint-disable-next-line re-lint/no-duplicate-code -- the double's deterministic-clock preamble, shared by shape with the agent-run-events double and by nothing else; see that file for why the two are not folded together
  readonly rows: TestReportRow[] = [];
  private readonly now: () => Date;
  private nextId = 1;

  constructor(opts: { now?: () => Date } = {}) {
    this.now = opts.now ?? (() => new Date());
  }

  async upsertLatest(report: NewTestReport): Promise<TestReportRow> {
    const existing = this.rows.findIndex(
      (row) => row.repo === report.repo && row.commit === report.commit,
    );
    const id = existing === -1 ? String(this.nextId++) : this.rows[existing].id;
    const row: TestReportRow = { ...report, id, receivedAt: this.now() };

    this.rows.splice(existing === -1 ? this.rows.length : existing, 1, row);

    return row;
  }

  async latestForBranch(
    repo: string,
    branch: string,
  ): Promise<TestReportRow | null> {
    const onBranch = this.rows
      .filter((row) => row.repo === repo && row.branch === branch)
      .sort(newestFirst);

    return onBranch[0] ?? null;
  }

  async forCommit(repo: string, commit: string): Promise<TestReportRow | null> {
    return (
      this.rows.find((row) => row.repo === repo && row.commit === commit) ??
      null
    );
  }

  async forCommitWithHistory(
    repo: string,
    commit: string,
  ): Promise<TestReportRow | null> {
    return completedReportOf(this, repo, commit);
  }

  async withHistory(head: TestReportRow): Promise<TestReportRow> {
    const earlier = this.rows
      .filter(
        (row) =>
          row.repo === head.repo &&
          row.branch === head.branch &&
          row.commit !== head.commit &&
          row.receivedAt <= head.receivedAt,
      )
      .sort(newestFirst)
      .slice(0, REPORT_HISTORY_DEPTH);

    return reportWithHistory(head, earlier);
  }

  async newestEvidence(
    repo: string,
    branch: string,
    files: readonly string[],
  ): Promise<EvidenceReport | null> {
    const onBranch = this.onBranchAnyCase(repo, branch);
    const head = onBranch.at(0);

    if (!head) {
      return null;
    }
    const before = onBranch.slice(1);
    const earlier = before.slice(0, REPORT_HISTORY_DEPTH);
    const older = filesNoneRan([head, ...earlier], files).flatMap((file) =>
      before
        .filter((row) => row.tests.some((test) => test.file === file))
        .slice(0, 1)
        .map((row) => fileRunOf(row, file)),
    );

    return evidenceWithHistory(head, [...earlier, ...older]);
  }

  private onBranchAnyCase(repo: string, branch: string): TestReportRow[] {
    const owner = repo.toLowerCase();

    return this.rows
      .filter(
        (row) => row.repo.toLowerCase() === owner && row.branch === branch,
      )
      .sort(newestFirst);
  }
}
