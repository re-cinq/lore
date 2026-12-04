/** The `owner/repo` a ref starts with: a bare repo, a task path under it, `#<n>` after it, or a `session:` ref. SQL matches with the same pattern, so every reader and writer of an episode names the same repository for it. */
export const REF_REPO_PATTERN = "^(?:session:)?([^/#\\s:]+/[^/#\\s]+)";
