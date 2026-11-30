import { apiFetch } from "./client";
import type { ApiResult } from "./result";
import type { components } from "./schema";

export type GithubInstallation = components["schemas"]["GithubInstallation"];

/** One organization of the list: a recorded installation, or an allowlisted organization with none (FR-595). */
export type GithubInstallationEntry =
  | (components["schemas"]["GithubInstallations"][number] & {
      connection_state?: "connected" | "suspended" | "not_connected";
    })
  | (GithubInstallation & {
      connection_state?: "connected" | "suspended";
    })
  | (Pick<GithubInstallation, "account_login"> & {
      connection_state: "not_connected";
    });

/** The GitHub accounts Lore is connected to (specs/4-ux-repo-onboarding FR-8), ordered by account login. */
export function listGithubInstallations(): Promise<
  ApiResult<GithubInstallationEntry[]>
> {
  return apiFetch("lore-api", "/api/github/installations");
}

/** Records the installation GitHub redirected an admin back with; lore-api confirms with GitHub that it is one of this App's installations before recording it. */
export function recordGithubInstallation(
  installationId: number,
): Promise<ApiResult<GithubInstallation>> {
  return apiFetch("lore-api", "/api/github/installations", {
    method: "POST",
    body: { installation_id: installationId },
  });
}

/** What lore-api's start-up check found missing on the GitHub App (specs/github-decides-repo-access FR-146). */
export type AppHealth = components["schemas"]["GithubAppHealth"];

/** GET /api/github/app-health: the App permissions and webhook setting found missing at start-up. */
export function fetchAppHealth(): Promise<ApiResult<AppHealth>> {
  return apiFetch("lore-api", "/api/github/app-health");
}
