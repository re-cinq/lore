/** What a caller writes to a repository's git data: a branch head, and the changes of one commit. */

export interface BranchHead {
  name: string;
  sha: string;
}

export type FileMode = "100644" | "100755" | "120000";

export type GitChange =
  | { path: string; mode: FileMode; text: string }
  | { path: string; mode: FileMode; base64: string }
  | { path: string; mode: "160000"; sha: string }
  | { path: string; delete: true };

export interface GitCommitDraft {
  message: string;
  changes: GitChange[];
  expectedHeadSha?: string;
}

/** What a branch reset may demand: the head it must still end at, and a tag to keep that head under (which needs the head). */
export interface ResetGuard {
  expectedSha?: string;
  backupTag?: string;
}
