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

const OTHER_STEP3_TABLE_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_ORG",
] as const;

describe("Step 3 boot validation (FR-381, FR-382, FR-064)", () => {
  it("refuses to start in Step 3 mode when GITHUB_APP_CLIENT_ID is missing", () => {
    expect(() =>
      enforceBootEnv(withoutKey(BASE_STEP3_ENV, "GITHUB_APP_CLIENT_ID")),
    ).toThrow(/GITHUB_APP_CLIENT_ID/);
    expect(() =>
      enforceBootEnv({ ...BASE_STEP3_ENV, GITHUB_APP_CLIENT_ID: "   " }),
    ).toThrow(/GITHUB_APP_CLIENT_ID/);
  });

  it("refuses to start in Step 3 mode when GITHUB_APP_CLIENT_SECRET is missing", () => {
    expect(() =>
      enforceBootEnv(withoutKey(BASE_STEP3_ENV, "GITHUB_APP_CLIENT_SECRET")),
    ).toThrow(/GITHUB_APP_CLIENT_SECRET/);
    expect(() =>
      enforceBootEnv({ ...BASE_STEP3_ENV, GITHUB_APP_CLIENT_SECRET: "" }),
    ).toThrow(/GITHUB_APP_CLIENT_SECRET/);
  });

  it("refuses to start in Step 3 mode when any other setting from the Step 3 settings table is missing, and starts when all are set or Step 3 is off", () => {
    const missingResults = OTHER_STEP3_TABLE_KEYS.map((key) => ({
      key,
      mentionsKey: captureThrow(() =>
        enforceBootEnv(withoutKey(BASE_STEP3_ENV, key)),
      ).includes(key),
    }));

    expect(missingResults).toEqual(
      OTHER_STEP3_TABLE_KEYS.map((key) => ({ key, mentionsKey: true })),
    );
    expect(() => enforceBootEnv(BASE_STEP3_ENV)).not.toThrow();
    expect(() => enforceBootEnv({})).not.toThrow();
  });
  it("starts in Step 3 mode with GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET unset or empty, and with both set", () => {
    const withoutOAuthApp: NodeJS.ProcessEnv = { ...BASE_STEP3_ENV };

    delete withoutOAuthApp.GITHUB_OAUTH_CLIENT_ID;
    delete withoutOAuthApp.GITHUB_OAUTH_CLIENT_SECRET;

    expect(() => enforceBootEnv(withoutOAuthApp)).not.toThrow();
    expect(() =>
      enforceBootEnv({
        ...BASE_STEP3_ENV,
        GITHUB_OAUTH_CLIENT_ID: "",
        GITHUB_OAUTH_CLIENT_SECRET: " ",
      }),
    ).not.toThrow();
    expect(() => enforceBootEnv(BASE_STEP3_ENV)).not.toThrow();
  });

  it("starts in Step 2 mode with only the App id, key and installation id, the OAuth app and GITHUB_ORG set", () => {
    const step2Env = Object.fromEntries(
      [
        "GITHUB_APP_ID",
        "GITHUB_APP_PRIVATE_KEY",
        "GITHUB_APP_INSTALLATION_ID",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
        "GITHUB_ORG",
      ].map((key) => [key, BASE_STEP3_ENV[key]]),
    );

    expect(() => enforceBootEnv(step2Env)).not.toThrow();
  });
});

function withoutKey(
  env: Record<string, string>,
  omitted: string,
): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };

  delete copy[omitted];

  return copy;
}

function captureThrow(run: () => void): string {
  try {
    run();

    return "";
  } catch (err) {
    return (err as Error).message;
  }
}
