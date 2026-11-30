/** FR-065, FR-208: at start, read what GitHub granted the App and where it sends webhooks, and warn on gaps; never fatal. */

import { githubHost, githubUrls } from "@re-cinq/lore-shared/github-host.js";
import type { GithubInstallationPayload } from "@re-cinq/lore-shared/github-installation/installation-from-github.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";
import { appJwt } from "../work/auth/upgrade-check-probe.js";
import { orgAllowlistFrom } from "../transport/routes/auth/oauth-config.js";
import { reconcileInstallations } from "./reconcile-installations.js";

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

export interface AppStartupFindings {
  missingPermissions: string[];
  webhookUrlSet: boolean | null;
}

export async function checkAppAtStartup(
  env: NodeJS.ProcessEnv = process.env,
  installations?: GithubInstallationsRepository,
): Promise<AppStartupFindings | null> {
  const credentials = appCredentials(env);

  if (!credentials) {
    return null;
  }
  const { granted, hook } = await probeApp(credentials, env);

  if (installations) {
    await reconcileAtStartup(credentials.headers, env, installations);
  }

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
    installationId
      ? probe<{ permissions?: Record<string, string> }>(
          `${api}/app/installations/${installationId}`,
          headers,
        )
      : null,
    probe<{ url?: string }>(`${api}/app/hook/config`, headers),
  ]);

  return { granted, hook };
}

function appCredentials(env: NodeJS.ProcessEnv) {
  const appId = env.GITHUB_APP_ID;
  const key = env.GITHUB_APP_PRIVATE_KEY;
  const installationId = env.GITHUB_APP_INSTALLATION_ID;

  if (!appId || !key) {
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

/** FR-569, FR-583, FR-597: seed and refresh the allowlisted installations from GitHub's list. With no organization listed it changes nothing: an emptied list must not remove every recorded installation (#3507). */
async function reconcileAtStartup(
  headers: Record<string, string>,
  env: NodeJS.ProcessEnv,
  installations: GithubInstallationsRepository,
): Promise<void> {
  const allowlist = orgAllowlistFrom(env);

  if (allowlist.length === 0) {
    console.warn(
      "[github-app] neither GITHUB_ORGS nor GITHUB_ORG names an organization: the recorded installations were left alone",
    );

    return;
  }
  const { api } = githubUrls(githubHost(env));
  const listed = await listAllInstallations(api, headers);

  if (listed) {
    await reconcileListed(listed, allowlist, installations);
  }
}

/** Reconciles the registry with GitHub's list and warns when no allowlisted organization has an active installation (FR-583). */
async function reconcileListed(
  listed: Parameters<typeof reconcileInstallations>[0],
  allowlist: string[],
  installations: GithubInstallationsRepository,
): Promise<void> {
  const active = await reconcileInstallations(listed, allowlist, installations);

  if (active === 0) {
    console.warn(
      `[github-app] no allowlisted organization (${allowlist.join(", ")}) has an active installation`,
    );
  }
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
  const page = await probePage(url, headers);

  return page ? (page.body as T) : null;
}

const MAX_INSTALLATION_PAGES = 50;

/** Follows `Link: rel="next"`; null when any page fails, so a partial list never removes a recorded installation. */
async function listAllInstallations(
  api: string,
  headers: Record<string, string>,
): Promise<GithubInstallationPayload[] | null> {
  const all: GithubInstallationPayload[] = [];
  let url: string | null = `${api}/app/installations?per_page=100`;

  for (let page = 0; url && page < MAX_INSTALLATION_PAGES; page += 1) {
    const result = await probePage(url, headers);

    if (!result || !Array.isArray(result.body)) {
      return null;
    }
    all.push(...(result.body as GithubInstallationPayload[]));
    url = result.next;
  }

  return url ? null : all;
}

const PROBE_TIMEOUT_MS = 10_000;

async function probePage(
  url: string,
  headers: Record<string, string>,
): Promise<{ body: unknown; next: string | null } | null> {
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.warn(`[github-app] ${url} answered ${response.status}`);

      return null;
    }

    return { body: await response.json(), next: nextLink(response.headers) };
  } catch (error) {
    console.warn(`[github-app] ${url} failed`, error);

    return null;
  }
}

function nextLink(headers: Headers): string | null {
  return (
    /<([^>]+)>\s*;\s*rel="next"/.exec(headers.get("link") ?? "")?.[1] ?? null
  );
}
