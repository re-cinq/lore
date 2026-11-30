import { describe, expect, it } from "vitest";
import { enforceBootEnv } from "./boot-env.js";

const BASE_STEP3_ENV: Record<string, string> = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: "pem-key-material",
  GITHUB_APP_INSTALLATION_ID: "987654",
  GITHUB_APP_CLIENT_ID: "Iv1.app-client-1",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret-1",
  LORE_USER_TOKEN_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret-1",
  GITHUB_OAUTH_CLIENT_ID: "oauth-client-1",
  GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret-1",
  GITHUB_ORG: "acme",
};

describe("Multi-organization boot environment allowlist (FR-560, FR-583, FR-587, FR-588)", () => {
  it("accepts Step 3 multi-org env with GITHUB_ORGS containing GITHUB_ORG in any letter case and without GITHUB_APP_INSTALLATION_ID, while keeping single-org GITHUB_ORG and GITHUB_APP_INSTALLATION_ID valid", () => {
    const multiOrgEnv: NodeJS.ProcessEnv = {
      ...BASE_STEP3_ENV,
      GITHUB_ORGS: "beta-org, ACME",
    };

    delete multiOrgEnv.GITHUB_APP_INSTALLATION_ID;

    expect(() => enforceBootEnv(multiOrgEnv)).not.toThrow();
    expect(() => enforceBootEnv(BASE_STEP3_ENV)).not.toThrow();
  });

  it("refuses to start when GITHUB_ORGS and GITHUB_ORG are both set and GITHUB_ORG is not in GITHUB_ORGS, naming both variables", () => {
    const mismatchedEnv: NodeJS.ProcessEnv = {
      ...BASE_STEP3_ENV,
      GITHUB_ORGS: "acme,beta-org",
      GITHUB_ORG: "outsider-org",
    };

    expect(() => enforceBootEnv(mismatchedEnv)).toThrow(
      /GITHUB_ORGS.*GITHUB_ORG|GITHUB_ORG.*GITHUB_ORGS/,
    );
  });

  it("refuses to start when GITHUB_ORGS is set and GITHUB_ORG is not, naming GITHUB_ORG", () => {
    const noPrimaryEnv: NodeJS.ProcessEnv = {
      ...BASE_STEP3_ENV,
      GITHUB_ORGS: "acme,beta-org",
    };

    delete noPrimaryEnv.GITHUB_ORG;
    delete noPrimaryEnv.GITHUB_APP_INSTALLATION_ID;

    expect(() => enforceBootEnv(noPrimaryEnv)).toThrow(
      /missing: .*GITHUB_ORG\b/,
    );
  });

  it("requires GITHUB_APP_INSTALLATION_ID when GITHUB_ORGS holds only commas and spaces, as on a single-organization install", () => {
    const unlistedEnv: NodeJS.ProcessEnv = {
      ...BASE_STEP3_ENV,
      GITHUB_ORGS: " , ,",
    };
    const withoutInstallation = { ...unlistedEnv };

    delete withoutInstallation.GITHUB_APP_INSTALLATION_ID;

    expect(() => enforceBootEnv(unlistedEnv)).not.toThrow();
    expect(() => enforceBootEnv(withoutInstallation)).toThrow(
      "Step 3 mode requires these settings, missing: GITHUB_APP_INSTALLATION_ID",
    );
  });
});
