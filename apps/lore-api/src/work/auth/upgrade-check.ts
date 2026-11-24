import { createSign } from "node:crypto";

export interface UpgradeCheckInput {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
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

const GITHUB_API = "https://api.github.com";

export async function runUpgradeCheck(
  input: UpgradeCheckInput,
): Promise<{ problems: string[] }> {
  const problems = unsetNames(input.env).map((name) => `${name} is not set`);
  const target = installationTarget(input.env);

  if (target) {
    problems.push(...(await checkInstallation(input.fetch, target)));
  }

  return { problems };
}

interface InstallationTarget {
  appId: string;
  key: string;
  installationId: string;
  org: string;
}

function unsetNames(env: Record<string, string | undefined>): string[] {
  return REQUIRED.filter((name) => !isSet(env[name]));
}

function isSet(value: string | undefined): boolean {
  return (value ?? "").trim() !== "";
}

function installationTarget(
  env: Record<string, string | undefined>,
): InstallationTarget | null {
  const appId = env.GITHUB_APP_ID;
  const key = env.GITHUB_APP_PRIVATE_KEY;
  const installationId = env.GITHUB_APP_INSTALLATION_ID;
  const org = env.GITHUB_ORG;

  if (!appId || !key || !installationId) {
    return null;
  }

  return org ? { appId, key, installationId, org } : null;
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
  const base = `${GITHUB_API}/app/installations/${encodeURIComponent(target.installationId)}`;
  const lookup = await doFetch(base, { headers: headers(jwt) });

  if (!lookup.ok) {
    return [
      `GitHub installation ${target.installationId} lookup failed with ${lookup.status}`,
    ];
  }
  const problems = installationProblems(
    (await lookup.json()) as InstallationBody,
    target.org,
  );

  return [...problems, ...(await probeMembers(doFetch, base, jwt, target.org))];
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

function membersProblem(level: string | undefined): string[] {
  const granted = level === "read" || level === "write";

  return granted ? [] : ["installation lacks the Members (read) permission"];
}

async function probeMembers(
  doFetch: typeof fetch,
  base: string,
  jwt: string,
  org: string,
): Promise<string[]> {
  const minted = await mintToken(doFetch, base, jwt);

  if (typeof minted !== "string") {
    return [`minting an installation token failed with ${minted.status}`];
  }
  const probe = await doFetch(
    `${GITHUB_API}/orgs/${encodeURIComponent(org)}/members?per_page=1`,
    { headers: headers(minted) },
  );

  return probe.ok
    ? []
    : [`listing members of ${org} failed with ${probe.status}`];
}

async function mintToken(
  doFetch: typeof fetch,
  base: string,
  jwt: string,
): Promise<string | { status: number }> {
  const response = await doFetch(`${base}/access_tokens`, {
    method: "POST",
    headers: headers(jwt),
  });

  if (!response.ok) {
    return { status: response.status };
  }

  return ((await response.json()) as { token: string }).token;
}

function headers(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
  };
}

export function appJwt(appId: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const enc = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iat: now - 60,
    exp: now + 540,
    iss: appId,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(privateKey, "base64url");

  return `${unsigned}.${signature}`;
}
