import { githubHost, githubUrls } from "@re-cinq/lore-shared/github-host.js";
import {
  hasExplicitGithubOrgs,
  servesGithubOrg,
} from "@re-cinq/lore-shared/github-orgs.js";
import {
  boundedFetch,
  type CheckLimits,
  DEFAULT_CHECK_LIMITS,
} from "./upgrade-check-deadline.js";
import {
  checkListedOrganizations,
  type UpgradeCheckOutcome,
} from "./upgrade-check-listed-orgs.js";
import {
  appJwt,
  githubHeaders,
  membersProblem,
  probeMembers,
} from "./upgrade-check-probe.js";

export interface UpgradeCheckInput {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  /** How long the check waits for GitHub; the defaults unless a test shortens them. */
  limits?: CheckLimits;
}

const REQUIRED = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_OAUTH_CLIENT_ID",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "GITHUB_ORG",
] as const;

type Env = Record<string, string | undefined>;

export type { UpgradeCheckOutcome };

export async function runUpgradeCheck(
  input: UpgradeCheckInput,
): Promise<UpgradeCheckOutcome> {
  const problems = settingProblems(input.env);
  const api = githubApi(input.env);

  if (typeof api !== "string") {
    return { problems: [...problems, api.problem], warnings: [] };
  }
  const limits = input.limits ?? DEFAULT_CHECK_LIMITS;
  const github = await githubFindings(
    { env: input.env, fetch: boundedFetch(input.fetch, limits) },
    api,
  );

  return {
    problems: [...problems, ...github.problems],
    warnings: github.warnings,
  };
}

/** The lines `upgrade-check-cli` prints and the code it exits with: only a problem fails the upgrade. */
export function reportUpgradeCheck(outcome: UpgradeCheckOutcome): {
  lines: string[];
  exitCode: number;
} {
  return {
    lines: [
      ...outcome.problems.map((problem) => `[lore] ${problem}`),
      ...outcome.warnings.map((warning) => `[lore] warning: ${warning}`),
    ],
    exitCode: outcome.problems.length > 0 ? 1 : 0,
  };
}

/** The settings lore-api refuses to start without (`enforceBootEnv`): each unset one, and a `GITHUB_ORGS` that leaves out `GITHUB_ORG`. */
function settingProblems(env: Env): string[] {
  return [
    ...unsetNames(env).map((name) => `${name} is not set`),
    ...organizationListProblem(env),
  ];
}

function organizationListProblem(env: Env): string[] {
  const org = env.GITHUB_ORG ?? "";
  const leftOut =
    hasExplicitGithubOrgs(env) && isSet(org) && !servesGithubOrg(env, org);

  return leftOut
    ? ["GITHUB_ORGS must contain GITHUB_ORG (the primary organization)"]
    : [];
}

/** On an install for one organization, the configured installation; where `GITHUB_ORGS` names organizations, each listed organization's installation in GitHub's list of the App's installations. */
async function githubFindings(
  input: UpgradeCheckInput,
  api: string,
): Promise<UpgradeCheckOutcome> {
  if (hasExplicitGithubOrgs(input.env)) {
    return organizationListProblem(input.env).length > 0
      ? { problems: [], warnings: [] }
      : checkListedOrganizations(input, api);
  }
  const target = installationTarget(input.env, api);

  return {
    problems: target ? await checkInstallation(input.fetch, target) : [],
    warnings: [],
  };
}

/** The API of the GitHub host this install talks to (`GITHUB_HOST`, github.com when unset), or why that setting cannot be used. */
function githubApi(env: Env): string | { problem: string } {
  try {
    return githubUrls(githubHost(env)).api;
  } catch (err) {
    return { problem: err instanceof Error ? err.message : String(err) };
  }
}

interface InstallationTarget {
  appId: string;
  key: string;
  installationId: string;
  org: string;
  api: string;
}

/** `GITHUB_APP_INSTALLATION_ID` is needed only on an install for one organization: with `GITHUB_ORGS` naming organizations Lore acts through each organization's own installation. */
function unsetNames(env: Env): string[] {
  const multiOrg = hasExplicitGithubOrgs(env);

  return REQUIRED.filter(
    (name) =>
      !isSet(env[name]) && !(multiOrg && name === "GITHUB_APP_INSTALLATION_ID"),
  );
}

function isSet(value: string | undefined): boolean {
  return (value ?? "").trim() !== "";
}

function installationTarget(
  env: Record<string, string | undefined>,
  api: string,
): InstallationTarget | null {
  const appId = env.GITHUB_APP_ID;
  const key = env.GITHUB_APP_PRIVATE_KEY;
  const installationId = env.GITHUB_APP_INSTALLATION_ID;
  const org = env.GITHUB_ORG;

  if (!appId || !key || !installationId) {
    return null;
  }

  return org ? { appId, key, installationId, org, api } : null;
}

async function checkInstallation(
  doFetch: typeof fetch,
  target: InstallationTarget,
): Promise<string[]> {
  try {
    return await inspectInstallation(doFetch, target);
  } catch (err) {
    return [
      `GitHub installation check failed: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
}

interface InstallationBody {
  account?: { login?: string };
  permissions?: Record<string, string>;
}

async function inspectInstallation(
  doFetch: typeof fetch,
  target: InstallationTarget,
): Promise<string[]> {
  const jwt = appJwt(target.appId, target.key);
  const base = `${target.api}/app/installations/${encodeURIComponent(target.installationId)}`;
  const lookup = await doFetch(base, { headers: githubHeaders(jwt) });

  if (!lookup.ok) {
    return [
      `GitHub installation ${target.installationId} lookup failed with ${lookup.status}`,
    ];
  }
  const problems = installationProblems(
    (await lookup.json()) as InstallationBody,
    target.org,
  );

  return [...problems, ...(await probeMembers(doFetch, base, jwt, target))];
}

function installationProblems(body: InstallationBody, org: string): string[] {
  return [
    ...accountProblem(body.account?.login, org),
    ...membersProblem(body.permissions?.members),
  ];
}

function accountProblem(login: string | undefined, org: string): string[] {
  const matches = (login ?? "").toLowerCase() === org.toLowerCase();

  return matches
    ? []
    : [`installation account ${login ?? "(none)"} is not GITHUB_ORG ${org}`];
}
