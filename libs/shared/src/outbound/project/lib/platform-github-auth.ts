import { enforceTrue } from "../../../lib/enforce.js";
import type { Octokit } from "octokit";
import { githubHost, githubUrls } from "../../../domain/github-host.js";
import { hasExplicitGithubOrgs } from "../../../domain/github-orgs.js";
import type { GithubInstallation } from "../../../domain/models/github-installation.js";
import type { GithubInstallationsRepository } from "../github-installations/github-installations-port.js";
import { guardAppClient, mintsInstallationToken } from "./app-client-guard.js";
import { withoutBlindRetryOnCreates } from "./octokit-retry-policy.js";

const CLIENT_WAITS = {
  on: {},
  off: { throttle: { enabled: false }, retry: { retryAfterBaseValue: 0 } },
} as const;

/** The Octokit options every client shares: the REST base URL of the configured GitHub host, and none of the client's own waits where LORE_GITHUB_CLIENT_WAITS is "off". The client spaces two writes a second apart and waits 1, 4 and 9 seconds between the retries of a failed read, which production owes GitHub and a test against a fake GitHub only sits out, so the test setups switch them off (tools/vitest/github-client-waits.ts); a failed read is still retried 3 times. */
export function octokitOptions(env: NodeJS.ProcessEnv): {
  baseUrl: string;
  throttle?: { enabled: false };
  retry?: { retryAfterBaseValue: 0 };
} {
  const waits = env.LORE_GITHUB_CLIENT_WAITS ?? "on";

  enforceTrue(
    waits === "on" || waits === "off",
    Error,
    `LORE_GITHUB_CLIENT_WAITS must be "on" or "off"; got "${waits}"`,
  );

  return { baseUrl: githubUrls(githubHost(env)).api, ...CLIENT_WAITS[waits] };
}

/** The installation recorded for the repo's owner (owner of owner/name, matched case-insensitively by the registry); undefined when there is no registry, no repo, no GITHUB_APP_ID, or (single-organization installs only) no row, so the caller falls back to GITHUB_APP_INSTALLATION_ID. A suspended row throws installation_suspended, and with GITHUB_ORGS naming an organization a missing row throws organization_not_connected, both naming the owner. */
export async function installationIdFor(
  installations: GithubInstallationsRepository | undefined,
  repo: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const owner = repo?.split("/")[0];

  if (!installations || !owner || !env.GITHUB_APP_ID) {
    return undefined;
  }

  return recordedInstallationId(
    await installations.findByAccount(owner),
    owner,
    env,
  );
}

function recordedInstallationId(
  row: GithubInstallation | null,
  owner: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (!row) {
    return missingInstallationId(owner, env);
  }
  enforceTrue(
    !row.suspendedAt,
    Error,
    `installation_suspended: the GitHub App installation for organization ${owner} is suspended`,
  );

  return row.installationId;
}

function missingInstallationId(
  owner: string,
  env: NodeJS.ProcessEnv,
): undefined {
  enforceTrue(
    !hasExplicitGithubOrgs(env),
    Error,
    `organization_not_connected: no GitHub App installation is recorded for organization ${owner}`,
  );

  return undefined;
}

/** Builds the lazily-imported Octokit client — GitHub App auth when the triple is set, else a plain token. */
export async function buildOctokit(
  env: NodeJS.ProcessEnv,
  extra: { throttle?: { enabled: boolean }; owner?: string } = {},
  installationId?: string,
): Promise<Octokit> {
  const { owner, ...octokitExtra } = extra;
  const appAuthed = await appOctokit(env, installationId, owner);

  return appAuthed ?? tokenOctokit(env, octokitExtra);
}

async function tokenOctokit(
  env: NodeJS.ProcessEnv,
  extra: { throttle?: { enabled: boolean } },
): Promise<Octokit> {
  const token = env.GITHUB_TOKEN;

  if (token) {
    const { Octokit } = await import("octokit");

    const client = withoutBlindRetryOnCreates(
      new Octokit({ ...octokitOptions(env), ...extra, auth: token }),
    );

    // The process's own token is the service's; any other env is a caller's own credential.
    return env === process.env ? guardAppClient(client) : client;
  }
  throw new Error(
    "GitHub not configured. Set GITHUB_APP_ID/PRIVATE_KEY/INSTALLATION_ID or GITHUB_TOKEN",
  );
}

/** Null unless the full GitHub App triple is present: the recorded installation wins over the environment's. */
async function appOctokit(
  env: NodeJS.ProcessEnv,
  recordedInstallationId?: string,
  owner?: string,
): Promise<Octokit | null> {
  const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
  const installationId =
    recordedInstallationId ?? env.GITHUB_APP_INSTALLATION_ID;

  if (!appId || !privateKey || !installationId) {
    return null;
  }

  return appClient(env, { appId, privateKey, installationId }, owner);
}

async function appClient(
  env: NodeJS.ProcessEnv,
  auth: { appId: string; privateKey: string; installationId: string },
  owner?: string,
): Promise<Octokit> {
  const { Octokit } = await import("octokit");
  const { createAppAuth } = await import("@octokit/auth-app");
  const client = guardAppClient(
    withoutBlindRetryOnCreates(
      new Octokit({
        ...octokitOptions(env),
        authStrategy: createAppAuth,
        auth,
      }),
    ),
  );

  return nameOwnerOnMintFailure(client, owner);
}

function nameOwnerOnMintFailure(
  client: Octokit,
  owner: string | undefined,
): Octokit {
  if (!owner) {
    return client;
  }
  client.hook.error("request", (error, options) => {
    throw mintsInstallationToken(options)
      ? new InstallationTokenMintError(owner, error)
      : error;
  });

  return client;
}

class InstallationTokenMintError extends Error {
  readonly status?: number;

  constructor(owner: string, cause: Error) {
    super(
      `installation_token_mint_failed: failed to mint a GitHub App installation token for organization ${owner}: ${cause.message}`,
      { cause },
    );
    this.name = "InstallationTokenMintError";
    this.status = httpStatusOf(cause);
  }
}

function httpStatusOf(cause: Error): number | undefined {
  return "status" in cause && typeof cause.status === "number"
    ? cause.status
    : undefined;
}
