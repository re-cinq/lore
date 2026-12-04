// What the GitHub port reads of a repository's history: a pull request or issue, a git tag and a published release, as GitHub records them.

export type TrackedKind = "pull" | "issue";

export interface TrackedEntry {
  kind: TrackedKind;
  number: number;
  title: string;
  body: string;
  /** The GitHub login that opened it. */
  author: string;
  labels: string[];
  /** RFC 3339, as are the other times. */
  openedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  /** When GitHub last changed it; a walk over the tracker continues from here. */
  updatedAt: string;
}

export interface TagEntry {
  name: string;
  /** The commit the tag points to. */
  sha: string;
}

export interface ReleaseEntry {
  tag: string;
  /** Empty when the release was given none; its tag titles it then. */
  name: string;
  body: string;
  /** The GitHub login that published it. */
  author: string;
  /** RFC 3339. */
  publishedAt: string;
}
