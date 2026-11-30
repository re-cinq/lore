/** Whether a pull request's author may write to the repository (FR-090, FR-092). */

const WRITE_LEVELS = ["admin", "maintain", "write"];

/** Whether a GitHub collaborator permission lets its holder push: `write`, `maintain` or `admin`. */
export function hasWriteLevel(permission: string): boolean {
  return WRITE_LEVELS.includes(permission);
}

export interface AuthorWriteDeps {
  /** Lore's own App login (`<slug>[bot]`), undefined where Lore runs on a plain token. */
  appLogin(): Promise<string | undefined>;
  /** GitHub's collaborator permission of a login on the repository. */
  permissionOf(repo: string, login: string): Promise<string>;
}

/** No author is no write. Lore's own App counts as write: it pushes through its installation, and GitHub reports a bot's collaborator permission as `none`. */
export async function authorHasWrite(
  deps: AuthorWriteDeps,
  repo: string,
  author: string | undefined,
): Promise<boolean> {
  if (!author) {
    return false;
  }

  if (author === (await deps.appLogin())) {
    return true;
  }

  return hasWriteLevel(await deps.permissionOf(repo, author));
}
