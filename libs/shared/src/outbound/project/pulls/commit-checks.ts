/** What a commit's CI reported, as two lists: check runs and commit statuses. */

export interface CommitCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  app: string | null;
}

export interface CommitStatus {
  context: string;
  state: string;
  description: string | null;
  targetUrl: string | null;
}

export interface CommitChecks {
  checkRuns: CommitCheckRun[];
  statuses: CommitStatus[];
}
