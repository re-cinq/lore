// What lore-api needs to run the GitHub sign-in: the GitHub App client, the token encryption key, its own public address (GitHub calls back there), and the UI and org it serves.

import { connectedOrgs } from "../../../work/auth/maker-membership.js";

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  apiUrl: string;
  uiUrl: string | undefined;
  org: string | undefined;
  /** Every connected organization a person may belong to: GITHUB_ORGS, else GITHUB_ORG (FR-579). */
  orgs?: string[];
  tokenEncryptionKey?: string;
}

type Env = Record<string, string | undefined>;

/** The sign-in's settings, or null while the GitHub App client, encryption key, or public address is not configured. */
export function oauthConfigFrom(env: Env): OAuthConfig | null {
  const credentials = appCredentials(env);
  const apiUrl = env.LORE_API_URL;

  if (!credentials || !apiUrl) {
    return null;
  }

  return {
    ...credentials,
    apiUrl: apiUrl.replace(/\/$/, ""),
    uiUrl: blankToUndefined(env.LORE_UI_URL),
    org: blankToUndefined(env.GITHUB_ORG),
    orgs: connectedOrgs(env),
  };
}

function appCredentials(env: Env) {
  const clientId = env.GITHUB_APP_CLIENT_ID;
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET;
  const tokenEncryptionKey = env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  return clientId && clientSecret && tokenEncryptionKey
    ? { clientId, clientSecret, tokenEncryptionKey }
    : null;
}

/** The operator's organization allowlist, lower-cased: the logins in `GITHUB_ORGS` (comma-separated), else, when it names none, the one login in `GITHUB_ORG` (specs/github-decides-repo-access FR-585, FR-586, FR-588). */
export function orgAllowlistFrom(env: Env): string[] {
  const listed = loginsIn(env.GITHUB_ORGS);

  return listed.length > 0 ? listed : loginsIn(env.GITHUB_ORG);
}

function loginsIn(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter((login) => login !== "");
}

/** Where GitHub sends the person back to after they consent. */
export function callbackUrl(config: OAuthConfig): string {
  return `${config.apiUrl}/api/auth/callback`;
}

function blankToUndefined(value: string | undefined): string | undefined {
  return value || undefined;
}
