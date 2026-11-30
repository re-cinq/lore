// Which GitHub organizations this install serves: the one rule every part of Lore reads the operator's list through (specs/github-decides-repo-access FR-585 to FR-588).

type Env = Record<string, string | undefined>;

/** The organizations the install serves, lower-cased and each named once: the logins in `GITHUB_ORGS` (comma-separated), else, when it names none, the one login in `GITHUB_ORG`. */
export function githubOrgs(env: Env): string[] {
  const listed = loginsIn(env.GITHUB_ORGS);

  return listed.length > 0 ? listed : loginsIn(env.GITHUB_ORG);
}

/** Whether the install serves this organization; logins compare without regard to letter case. */
export function servesGithubOrg(env: Env, login: string): boolean {
  return githubOrgs(env).includes(login.trim().toLowerCase());
}

/** Whether `GITHUB_ORGS` itself names an organization, which makes this a multi-organization install; a list of only commas and spaces is no list. */
export function hasExplicitGithubOrgs(env: Env): boolean {
  return loginsIn(env.GITHUB_ORGS).length > 0;
}

function loginsIn(raw: string | undefined): string[] {
  const logins = (raw ?? "")
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter((login) => login !== "");

  return [...new Set(logins)];
}
