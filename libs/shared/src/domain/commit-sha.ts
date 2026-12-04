/** A full 40-character commit id, the only ref a report's `path#ordinal` anchors are read at: GitHub's contents read also takes a branch or tag name, and a short hex such as `deadbeef` can be one, so a spec read there could come from a ref that moves. */
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

export function isFullCommitSha(ref: string): boolean {
  return FULL_COMMIT_SHA.test(ref);
}
