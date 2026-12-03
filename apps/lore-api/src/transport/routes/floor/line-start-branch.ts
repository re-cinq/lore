// The branch names a line start takes in a git start item: the names git takes as a branch, less the few that git would read as another ref.

/** The longest branch name taken, as the git hosts limit a ref. */
const MAX_BRANCH_LENGTH = 255;

/** What `git check-ref-format --branch` refuses: whitespace, control characters, `~ ^ : ? * [ \`, `..`, `@{`, a leading `-` or `/`, `//`, a part that starts with `.`, a trailing `/` or `.`, a part ending in `.lock`, and `HEAD`; and, beyond git, the lone `@` (git reads it as `HEAD`), `HEAD` in any letter case, and a name starting with `refs/`, which git reads as a full ref name rather than a branch. */
const NOT_IN_A_BRANCH = [
  // eslint-disable-next-line no-control-regex -- control characters are exactly what a branch may not hold.
  /[\s\x00-\x1f\x7f~^:?*[\\]/,
  /\.\./,
  /@\{/,
  /^[-/]/,
  /\/\//,
  /(^|\/)\./,
  /[/.]$/,
  /\.lock(\/|$)/,
  /^@$/,
  /^head$/i,
  /^refs\//,
];

/** A branch name `git check-ref-format --branch` takes, other than `HEAD` or one starting with `refs/`: not empty, at most 255 characters, and nothing `NOT_IN_A_BRANCH` names. A later `@` is part of the branch (`feature@v2`). */
export function isBranchName(branch: string): boolean {
  return (
    branch.length > 0 &&
    branch.length <= MAX_BRANCH_LENGTH &&
    !NOT_IN_A_BRANCH.some((rule) => rule.test(branch))
  );
}
