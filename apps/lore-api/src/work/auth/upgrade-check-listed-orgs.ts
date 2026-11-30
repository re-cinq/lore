import { githubOrgs } from "@re-cinq/lore-shared/github-orgs.js";
import {
  appJwt,
  githubHeaders,
  membersProblem,
  probeMembers,
} from "./upgrade-check-probe.js";

/** What the check found: a problem fails the upgrade, a warning is printed and does not. */
export interface UpgradeCheckOutcome {
  problems: string[];
  warnings: string[];
}

interface ListedInstallation {
  id: number;
  account?: { login?: string };
  permissions?: Record<string, string>;
  suspended_at?: string | null;
}

interface AppSession {
  fetch: typeof fetch;
  api: string;
  jwt: string;
}

interface ListedOrg {
  org: string;
  installation: ListedInstallation | undefined;
}

const NOTHING_FOUND: UpgradeCheckOutcome = { problems: [], warnings: [] };

/** Each listed organization's installation, found in GitHub's list of the App's installations: the pre-upgrade Job holds the App's credentials and no database, and the registry lore-api keeps is seeded from this same list at start. */
export async function checkListedOrganizations(
  input: { env: Record<string, string | undefined>; fetch: typeof fetch },
  api: string,
): Promise<UpgradeCheckOutcome> {
  const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: key } = input.env;

  if (!appId || !key) {
    return NOTHING_FOUND;
  }

  try {
    const session = { fetch: input.fetch, api, jwt: appJwt(appId, key) };

    return await inspectListedOrganizations(session, githubOrgs(input.env));
  } catch (err) {
    return { problems: [checkFailure(err)], warnings: [] };
  }
}

function checkFailure(err: unknown): string {
  return `GitHub installation check failed: ${err instanceof Error ? err.message : String(err)}`;
}

async function inspectListedOrganizations(
  session: AppSession,
  orgs: string[],
): Promise<UpgradeCheckOutcome> {
  const listed = await listInstallations(session);

  if (!Array.isArray(listed)) {
    return { problems: [listRefused(listed.status)], warnings: [] };
  }
  const found = orgs.map((org) => ({
    org,
    installation: listed.find((installation) => loginOf(installation) === org),
  }));

  return {
    problems: await installationProblems(session, found),
    warnings: connectionWarnings(found),
  };
}

function listRefused(status: number): string {
  return `listing the App's installations failed with ${status}`;
}

function loginOf(installation: ListedInstallation): string {
  const login = installation.account?.login ?? "";

  return login.toLowerCase();
}

/** Every page GitHub has: the check's own deadline (`boundedFetch`) is what ends a list that never does. */
async function listInstallations(
  session: AppSession,
): Promise<ListedInstallation[] | { status: number }> {
  const all: ListedInstallation[] = [];
  const init = { headers: githubHeaders(session.jwt) };
  let url: string | null = `${session.api}/app/installations?per_page=100`;

  while (url) {
    const response: Response = await session.fetch(url, init);

    if (!response.ok) {
      return { status: response.status };
    }
    all.push(...((await response.json()) as ListedInstallation[]));
    url = nextLink(response.headers);
  }

  return all;
}

function nextLink(responseHeaders: Headers): string | null {
  const link = responseHeaders.get("link") ?? "";

  return /<([^>]+)>\s*;\s*rel="next"/.exec(link)?.[1] ?? null;
}

async function installationProblems(
  session: AppSession,
  found: ListedOrg[],
): Promise<string[]> {
  const problems: string[] = [];

  for (const listedOrg of found) {
    problems.push(...(await activeInstallationProblems(session, listedOrg)));
  }

  return problems;
}

/** What the check of one organization does for the configured installation, for a listed organization's active installation: Members (read), a minted token, one member listed. */
async function activeInstallationProblems(
  session: AppSession,
  { org, installation }: ListedOrg,
): Promise<string[]> {
  if (!installation || installation.suspended_at) {
    return [];
  }
  const base = `${session.api}/app/installations/${installation.id}`;
  const problems = [
    ...membersProblem(installation.permissions?.members),
    ...(await probeMembers(session.fetch, base, session.jwt, {
      api: session.api,
      org,
    })),
  ];

  return problems.map((problem) => `${org}: ${problem}`);
}

/** An organization with no active installation is a warning, as at start (FR-583): refusing on a mistyped list would stop the whole upgrade. */
function connectionWarnings(found: ListedOrg[]): string[] {
  const each = found.flatMap(connectionWarning);
  const orgs = found.map(({ org }) => org).join(", ");

  return each.length === found.length
    ? [...each, `no listed organization (${orgs}) has an active installation`]
    : each;
}

function connectionWarning({ org, installation }: ListedOrg): string[] {
  if (!installation) {
    return [
      `${org} is listed in GITHUB_ORGS and the App is not installed there`,
    ];
  }

  return installation.suspended_at
    ? [`${org}: the App's installation is suspended`]
    : [];
}
