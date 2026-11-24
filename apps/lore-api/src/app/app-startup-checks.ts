/** FR-065, FR-208: at start, read what GitHub granted the App and where it sends webhooks, and warn on gaps; never fatal. */

import { githubHost, githubUrls } from "@re-cinq/lore-shared/github-host.js";
import { appJwt } from "../work/auth/upgrade-check.js";

const REQUIRED_PERMISSIONS = [
  "actions",
  "actions_variables",
  "checks",
  "contents",
  "issues",
  "members",
  "metadata",
  "pull_requests",
  "repository_hooks",
  "secrets",
  "workflows",
] as const;

const PROBE_TIMEOUT_MS = 10_000;

export interface AppStartupFindings {
  missingPermissions: string[];
  webhookUrlSet: boolean | null;
}

export async function checkAppAtStartup(
  env: NodeJS.ProcessEnv = process.env,
): Promise<AppStartupFindings | null> {
  const credentials = appCredentials(env);

  if (!credentials) {
    return null;
  }
  const { granted, hook } = await probeApp(credentials, env);

  return {
    missingPermissions: warnMissingPermissions(granted),
    webhookUrlSet: warnMissingWebhook(hook),
  };
}

async function probeApp(
  { headers, installationId }: NonNullable<ReturnType<typeof appCredentials>>,
  env: NodeJS.ProcessEnv,
) {
  const { api } = githubUrls(githubHost(env));
  const [granted, hook] = await Promise.all([
    probe<{ permissions?: Record<string, string> }>(
      `${api}/app/installations/${installationId}`,
      headers,
    ),
    probe<{ url?: string }>(`${api}/app/hook/config`, headers),
  ]);

  return { granted, hook };
}

function appCredentials(env: NodeJS.ProcessEnv) {
  const appId = env.GITHUB_APP_ID;
  const key = env.GITHUB_APP_PRIVATE_KEY;
  const installationId = env.GITHUB_APP_INSTALLATION_ID;

  if (!appId || !key || !installationId) {
    return null;
  }

  return {
    installationId,
    headers: {
      authorization: `Bearer ${appJwt(appId, key)}`,
      accept: "application/vnd.github+json",
    },
  };
}

function warnMissingPermissions(
  body: { permissions?: Record<string, string> } | null,
): string[] {
  if (!body) {
    return [];
  }
  const missing = REQUIRED_PERMISSIONS.filter(
    (name) => !body.permissions?.[name],
  );

  for (const name of missing) {
    console.warn(`[github-app] installation lacks required permission ${name}`);
  }

  return missing;
}

function warnMissingWebhook(body: { url?: string } | null): boolean | null {
  if (!body) {
    return null;
  }
  const set = typeof body.url === "string" && body.url.trim() !== "";

  if (!set) {
    console.warn("[github-app] App has no webhook URL configured");
  }

  return set;
}

async function probe<T>(
  url: string,
  headers: Record<string, string>,
): Promise<T | null> {
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.warn(`[github-app] ${url} answered ${response.status}`);

      return null;
    }

    return (await response.json()) as T;
  } catch (error) {
    console.warn(`[github-app] ${url} failed`, error);

    return null;
  }
}
