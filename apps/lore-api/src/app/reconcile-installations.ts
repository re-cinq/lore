import {
  installationFromGithub,
  type GithubInstallationPayload,
} from "@re-cinq/lore-shared/github-installation/installation-from-github.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";

/** Brings lore.github_installations in line with what GitHub lists for the App, for the operator's allowlisted organizations only (specs/github-decides-repo-access FR-569, FR-574); answers how many of them are active (not suspended). */
export async function reconcileInstallations(
  listed: readonly GithubInstallationPayload[],
  allowlist: readonly string[],
  installations: GithubInstallationsRepository,
): Promise<number> {
  const allowed = listed.filter(({ account }) =>
    allowlist.includes(account.login.toLowerCase()),
  );
  const keep = new Set(allowed.map((entry) => String(entry.id)));

  for (const entry of allowed) {
    await installations.upsert(installationFromGithub(entry));
  }

  for (const row of await installations.list()) {
    if (!keep.has(row.installationId)) {
      await installations.remove(row.installationId);
    }
  }

  return allowed.filter((entry) => entry.suspended_at === null).length;
}
