import { describe, it, expect } from "vitest";
import { oauthConfigFrom, orgAllowlistFrom } from "./oauth-config.js";

const ENCRYPTION_KEY = "0123456789abcdef".repeat(4);

const env = {
  GITHUB_APP_CLIENT_ID: "Iv1.app-client-1",
  GITHUB_APP_CLIENT_SECRET: "app-secret-1",
  GITHUB_APP_ID: "99999",
  GITHUB_OAUTH_CLIENT_ID: "oauth-client-1",
  GITHUB_OAUTH_CLIENT_SECRET: "oauth-secret-1",
  LORE_API_URL: "https://lore-api.example/",
  LORE_UI_URL: "https://lore.example",
  GITHUB_ORG: "re-cinq",
  LORE_USER_TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
};

describe("oauthConfigFrom", () => {
  it("reads the GitHub App client credentials, token encryption key, public API address, UI and org from the environment", () => {
    expect(oauthConfigFrom(env)).toEqual({
      clientId: "Iv1.app-client-1",
      clientSecret: "app-secret-1",
      apiUrl: "https://lore-api.example",
      uiUrl: "https://lore.example",
      org: "re-cinq",
      orgs: ["re-cinq"],
      tokenEncryptionKey: ENCRYPTION_KEY,
    });
  });

  it("returns null when the GitHub App client id is missing", () => {
    expect(
      oauthConfigFrom({ ...env, GITHUB_APP_CLIENT_ID: undefined }),
    ).toBeNull();
  });

  it("returns null when the GitHub App client secret is empty", () => {
    expect(
      oauthConfigFrom({ ...env, GITHUB_APP_CLIENT_SECRET: "" }),
    ).toBeNull();
  });

  it("returns null when the public API address is missing", () => {
    expect(oauthConfigFrom({ ...env, LORE_API_URL: undefined })).toBeNull();
  });

  it("returns null when the user token encryption key is missing", () => {
    expect(
      oauthConfigFrom({ ...env, LORE_USER_TOKEN_ENCRYPTION_KEY: undefined }),
    ).toBeNull();
  });

  it("leaves the org and the UI unset when the environment has none", () => {
    expect(
      oauthConfigFrom({
        ...env,
        GITHUB_ORG: undefined,
        LORE_UI_URL: undefined,
      }),
    ).toMatchObject({ org: undefined, uiUrl: undefined });
  });
});

describe("orgAllowlistFrom", () => {
  it("lists the lower-cased GITHUB_ORGS logins, falls back to GITHUB_ORG when unset, and ignores blanks", () => {
    expect(
      orgAllowlistFrom({
        GITHUB_ORGS: " Beta-Org, ACME ,,",
        GITHUB_ORG: "acme",
      }),
    ).toEqual(["beta-org", "acme"]);
    expect(orgAllowlistFrom({ GITHUB_ORG: "Acme" })).toEqual(["acme"]);
    expect(orgAllowlistFrom({ GITHUB_ORGS: "  " })).toEqual([]);
  });

  it("falls back to GITHUB_ORG when GITHUB_ORGS names no organization, and is empty when neither does", () => {
    expect(
      [
        { GITHUB_ORGS: " , ,", GITHUB_ORG: "Acme" },
        { GITHUB_ORGS: "", GITHUB_ORG: "Acme" },
        { GITHUB_ORGS: " , ," },
        {},
      ].map(orgAllowlistFrom),
    ).toEqual([["acme"], ["acme"], [], []]);
  });

  it("names a repeated organization once", () => {
    expect(orgAllowlistFrom({ GITHUB_ORGS: "Acme, acme ,Globex" })).toEqual([
      "acme",
      "globex",
    ]);
  });
});

describe("oauthConfigFrom organizations", () => {
  it("gives the sign-in the lower-cased list, each organization once, and GITHUB_ORG when GITHUB_ORGS holds only commas and spaces", () => {
    expect(
      [
        { ...env, GITHUB_ORGS: "Re-Cinq, re-cinq ,Globex" },
        { ...env, GITHUB_ORGS: " , ,", GITHUB_ORG: "Re-Cinq" },
        { ...env, GITHUB_ORGS: " , ,", GITHUB_ORG: undefined },
      ].map((settings) => oauthConfigFrom(settings)?.orgs),
    ).toEqual([["re-cinq", "globex"], ["re-cinq"], []]);
  });
});
