/** What GitHub says about a repository, and how two refs of it differ. */

export interface RepositoryFacts {
  defaultBranch: string;
  visibility: "public" | "private" | "internal";
}

export interface ChangedFile {
  filename: string;
  status: string;
}

export interface RefComparison {
  ahead: number;
  behind: number;
  files: ChangedFile[];
}
