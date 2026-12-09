import { describe, expect, it } from "vitest";
import {
  onboardInstallationProblem,
  type OnboardInstallationDeps,
} from "./onboard-installation.js";

function depsWith(
  over: Partial<OnboardInstallationDeps> = {},
): OnboardInstallationDeps {
  return {
    appConfigured: true,
    expectedInstallationId: () => Promise.resolve("42"),
    installationOfRepo: () => Promise.resolve({ id: "42", suspended: false }),
    ...over,
  };
}

describe("whether the App's installation is active and holds the repository of an onboarding", () => {
  it("finds no problem when the installation Lore uses for acme holds acme/app and is not suspended", async () => {
    expect(await onboardInstallationProblem(depsWith(), "acme/app")).toBeNull();
  });

  it("refuses acme/app when no installation of the App holds it", async () => {
    expect(
      await onboardInstallationProblem(
        depsWith({ installationOfRepo: () => Promise.resolve(null) }),
        "acme/app",
      ),
    ).toBe("Lore's GitHub App is not installed on acme/app");
  });

  it("refuses acme/app when GitHub says its installation is suspended", async () => {
    expect(
      await onboardInstallationProblem(
        depsWith({
          installationOfRepo: () =>
            Promise.resolve({ id: "42", suspended: true }),
        }),
        "acme/app",
      ),
    ).toBe("the GitHub App installation that holds acme/app is suspended");
  });

  it("refuses acme/app when it is held by another installation than the one Lore uses for acme", async () => {
    expect(
      await onboardInstallationProblem(
        depsWith({
          installationOfRepo: () =>
            Promise.resolve({ id: "77", suspended: false }),
        }),
        "acme/app",
      ),
    ).toBe(
      "acme/app is held by installation 77 of the GitHub App, not by installation 42, which Lore uses for acme",
    );
  });

  it("throws on Lore's own record of a suspended installation, which the check reports as its refusal", async () => {
    await expect(
      onboardInstallationProblem(
        depsWith({
          expectedInstallationId: () =>
            Promise.reject(
              new Error(
                "installation_suspended: the GitHub App installation for organization acme is suspended",
              ),
            ),
        }),
        "acme/app",
      ),
    ).rejects.toThrow(
      new Error(
        "installation_suspended: the GitHub App installation for organization acme is suspended",
      ),
    );
  });

  it("asks GitHub nothing on a deployment that does not run on the App", async () => {
    let asked = 0;
    const problem = await onboardInstallationProblem(
      depsWith({
        appConfigured: false,
        installationOfRepo: () => {
          asked += 1;

          return Promise.resolve(null);
        },
      }),
      "acme/app",
    );

    expect({ problem, asked }).toEqual({ problem: null, asked: 0 });
  });
});
