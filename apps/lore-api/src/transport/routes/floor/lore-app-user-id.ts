// The numeric GitHub user id of Lore's own App bot user (`<slug>[bot]`), read from GitHub once per process so no login or id is hardcoded.

export interface UserIdLookup {
  userIdOfLogin(repo: string, login: string): Promise<number>;
}

export type LoreAppUserId = (
  repo: string,
  github: UserIdLookup,
) => Promise<number | undefined>;

/** Remembers the first id GitHub answers; a failed read is forgotten and thrown, so the next caller asks again. Undefined where Lore runs on a plain token: then no user is Lore's App. */
export function loreAppUserIdReader(
  readLogin: () => Promise<string | undefined>,
): LoreAppUserId {
  let known: number | undefined;

  return async (repo, github) => {
    if (known !== undefined) {
      return known;
    }
    const login = await readLogin();

    if (!login) {
      return undefined;
    }
    known = await github.userIdOfLogin(repo, login);

    return known;
  };
}
