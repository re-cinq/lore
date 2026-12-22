import { enforceTrue } from "../lib/enforce.js";

export const DEFAULT_GITHUB_HOST = "github.com";

export interface GithubUrls {
  web: string;
  api: string;
  oauthAuthorize: string;
  oauthToken: string;
}

const BARE_HOST = /^[^\s/:]+(:\d+)?$/;
const DATA_RESIDENCY_SUFFIX = ".ghe.com";

// eslint-disable-next-line re-lint/no-duplicate-code -- web-ui does not import lore-shared, so its host helpers are a copy of this module
export function githubHost(env: NodeJS.ProcessEnv = process.env): string {
  const trimmed = env.GITHUB_HOST?.trim();
  const configured = trimmed?.toLowerCase();

  if (!configured) {
    return DEFAULT_GITHUB_HOST;
  }

  enforceTrue(
    BARE_HOST.test(configured),
    Error,
    `GITHUB_HOST must be a bare host name, got "${env.GITHUB_HOST}"`,
  );

  return configured;
}

export function githubUrls(host: string = githubHost()): GithubUrls {
  const web = `https://${host}`;
  const api = host.endsWith(DATA_RESIDENCY_SUFFIX)
    ? `https://api.${host}`
    : `${web}/api/v3`;

  return {
    web,
    api: host === DEFAULT_GITHUB_HOST ? "https://api.github.com" : api,
    oauthAuthorize: `${web}/login/oauth/authorize`,
    oauthToken: `${web}/login/oauth/access_token`,
  };
}

export function githubHostPattern(host: string = githubHost()): string {
  return host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function githubIssueUrl(
  repo: string,
  number: number | string,
  host: string = githubHost(),
): string {
  return `${githubUrls(host).web}/${repo}/issues/${number}`;
}

export function githubBlobUrl(
  repo: string,
  commit: string,
  path: string,
  host: string = githubHost(),
): string {
  return `${githubUrls(host).web}/${repo}/blob/${commit}/${path}`;
}

export function githubPullUrl(
  repo: string,
  number: number | string,
  host: string = githubHost(),
): string {
  return `${githubUrls(host).web}/${repo}/pull/${number}`;
}

/** The `iss` of the identity tokens GitHub Actions issues on this host. */
export function actionsTokenIssuer(host: string): string {
  if (host === DEFAULT_GITHUB_HOST) {
    return "https://token.actions.githubusercontent.com";
  }

  return host.endsWith(DATA_RESIDENCY_SUFFIX)
    ? `https://token.actions.${host}`
    : `https://${host}/_services/token`;
}
