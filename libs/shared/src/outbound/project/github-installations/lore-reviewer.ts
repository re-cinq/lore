// The lore-reviewer GitHub App (specs/protected-branch-merge): a second App whose only job is to approve. GitHub refuses an approval from the account that opened a pull request, and Lore's own App opens the implementation loop's, onboarding's and spec upkeep's, so the auto-merge loop approves those as lore-reviewer.
import { PlatformGitHub } from "../lib/platform-github.js";
import { orgInstallationId } from "./github-app-octokit.js";

/** A GitHub client authenticated as lore-reviewer, or null where its three LORE_REVIEWER_APP_* values are not all set. */
export function loreReviewerGitHub(
  env: NodeJS.ProcessEnv = process.env,
): PlatformGitHub | null {
  const {
    LORE_REVIEWER_APP_ID: appId,
    LORE_REVIEWER_APP_PRIVATE_KEY: privateKey,
    LORE_REVIEWER_APP_INSTALLATION_ID: installationId,
  } = env;

  if (!appId || !privateKey || !installationId) {
    return null;
  }

  return new PlatformGitHub(
    reviewerEnv(env, { appId, privateKey, installationId }),
  );
}

/** A GitHub client authenticated as lore-reviewer on `repo`'s owner, or null where the reviewer App is not configured or not installed there, so Lore posts as its own App (FR-558, FR-596). `LORE_REVIEWER_APP_INSTALLATION_ID` applies only to a repository owned by `GITHUB_ORG`. */
export async function reviewerGitHubFor(
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PlatformGitHub | null> {
  const appId = env.LORE_REVIEWER_APP_ID;
  const privateKey = env.LORE_REVIEWER_APP_PRIVATE_KEY;

  if (!appId || !privateKey) {
    return null;
  }
  const installationId = await installationIdForRepo(repo, env);

  if (!installationId) {
    return null;
  }

  return new PlatformGitHub(
    reviewerEnv(env, { appId, privateKey, installationId }),
  );
}

const CLIENT_SETTINGS = ["GITHUB_HOST", "LORE_GITHUB_CLIENT_WAITS"] as const;

/** The environment of a client that acts as lore-reviewer: the reviewer App's credentials under the names a client reads, on the GitHub host and with the client waits of the process. */
function reviewerEnv(
  env: NodeJS.ProcessEnv,
  app: { appId: string; privateKey: string; installationId: string },
): NodeJS.ProcessEnv {
  const settings = CLIENT_SETTINGS.filter((name) => env[name] !== undefined);

  return {
    ...Object.fromEntries(settings.map((name) => [name, env[name]])),
    GITHUB_APP_ID: app.appId,
    GITHUB_APP_PRIVATE_KEY: app.privateKey,
    GITHUB_APP_INSTALLATION_ID: app.installationId,
  };
}

async function installationIdForRepo(
  repo: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const owner = repo.split("/")[0] ?? "";
  const staticId = staticInstallationForOwner(owner, env);

  if (staticId) {
    return staticId;
  }
  const resolvedId = await reviewerInstallationFor(owner, env);

  return typeof resolvedId === "number" ? String(resolvedId) : null;
}

function staticInstallationForOwner(
  owner: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const staticId = env.LORE_REVIEWER_APP_INSTALLATION_ID;
  const homeOrg = env.GITHUB_ORG;

  if (!staticId || !homeOrg) {
    return null;
  }

  return owner.toLowerCase() === homeOrg.toLowerCase() ? staticId : null;
}

const installationIds = new Map<string, number>();

/** The reviewer App's installation id on `owner` (`GET /orgs/{owner}/installation`, cached per owner once found), or null where the reviewer App is not configured or not installed there (FR-558, FR-596). */
export async function reviewerInstallationFor(
  owner: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number | null> {
  const appId = env.LORE_REVIEWER_APP_ID;
  const privateKey = env.LORE_REVIEWER_APP_PRIVATE_KEY;

  if (!appId || !privateKey) {
    return null;
  }
  const key = `${appId}|${owner.toLowerCase()}`;
  const cached = installationIds.get(key);

  if (cached !== undefined) {
    return cached;
  }
  const id = await orgInstallationId({ appId, privateKey }, owner);

  if (typeof id === "number") {
    installationIds.set(key, id);
  }

  return id;
}
