// The login Lore's own pull requests carry on this install, for the one caller that has to prove a pull request its own before it deletes that pull request's branch (specs/machine-callers-own-credentials FR-678): the App's bot login where Lore runs as an App, the login of the token it runs on otherwise. `loreAppLogin` stays what it is for its other callers, to whom a plain token is no bot.
import { buildOctokit } from "../lib/platform-github-auth.js";
import { loreAppLogin, type AppLogin } from "./lore-app-login.js";

export interface OwnLoginDeps {
  appLogin: AppLogin;
  /** The plain token Lore runs on, when it has one. */
  token: () => string | undefined;
  /** Who GitHub says the token is (`GET /user`). */
  tokenLogin: (token: string) => Promise<string>;
}

/** The App's login when there is one. Otherwise the token's, read from GitHub once per token and process; a read that fails answers undefined and is forgotten, so the caller sees a login it cannot establish and the next caller asks again. */
export function ownLoginReader(deps: OwnLoginDeps): AppLogin {
  const known = new Map<string, string>();

  return async () => (await deps.appLogin()) ?? tokenLoginOf(deps, known);
}

async function tokenLoginOf(
  deps: OwnLoginDeps,
  known: Map<string, string>,
): Promise<string | undefined> {
  const token = deps.token();

  if (!token) {
    return undefined;
  }
  const login =
    known.get(token) ?? (await deps.tokenLogin(token).catch(() => undefined));

  if (login) {
    known.set(token, login);
  }

  return login;
}

async function githubTokenLogin(): Promise<string> {
  const { users } = (await buildOctokit(process.env)).rest;
  const { data: user } = await users.getAuthenticated();

  return user.login;
}

export const loreOwnLogin: AppLogin = ownLoginReader({
  appLogin: loreAppLogin,
  token: () => process.env.GITHUB_TOKEN,
  tokenLogin: githubTokenLogin,
});
