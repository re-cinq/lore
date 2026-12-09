// Whether the App's installation is active and holds the repository an onboarding run is about to write to (#4341), read from GitHub at that moment.

export interface OnboardInstallationDeps {
  /** False on a deployment that acts with a plain token: it has no installation to ask about. */
  appConfigured: boolean;
  /** The installation Lore uses for the repository's owner; throws when Lore's own record says it is suspended or not connected. */
  expectedInstallationId(repo: string): Promise<string | undefined>;
  /** The installation GitHub says holds the repository, null when none does. */
  installationOfRepo(
    repo: string,
  ): Promise<{ id: string; suspended: boolean } | null>;
}

/** The reason the App cannot act on the repository, or null when its installation is active and holds it. */
export async function onboardInstallationProblem(
  deps: OnboardInstallationDeps,
  repo: string,
): Promise<string | null> {
  if (!deps.appConfigured) {
    return null;
  }
  const held = await deps.installationOfRepo(repo);

  if (!held) {
    return `Lore's GitHub App is not installed on ${repo}`;
  }

  if (held.suspended) {
    return `the GitHub App installation that holds ${repo} is suspended`;
  }

  return otherInstallationProblem(
    repo,
    held.id,
    await deps.expectedInstallationId(repo),
  );
}

function otherInstallationProblem(
  repo: string,
  heldBy: string,
  expected: string | undefined,
): string | null {
  return expected === undefined || expected === heldBy
    ? null
    : `${repo} is held by installation ${heldBy} of the GitHub App, not by installation ${expected}, which Lore uses for ${repo.split("/")[0]}`;
}
