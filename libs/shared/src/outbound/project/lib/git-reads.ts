/** What GitHub says about a repository, and how two refs of it differ. */

export interface RepositoryFacts {
  defaultBranch: string;
  visibility: "public" | "private" | "internal";
}

export interface ChangedFile {
  filename: string;
  status: string;
}

export interface CompareCommit {
  sha: string;
  message: string;
  author: string | null;
}

export interface RefComparison {
  ahead: number;
  behind: number;
  files: ChangedFile[];
  /** The first page of commits GitHub gives; present only when asked for. */
  commits?: CompareCommit[];
}

export interface CommitInfo {
  sha: string;
  message: string;
  parents: string[];
}
