import { describe, expect, it } from "vitest";
import {
  githubOrgs,
  hasExplicitGithubOrgs,
  servesGithubOrg,
} from "./github-orgs.js";

describe("githubOrgs", () => {
  it("answers one lower-cased list for every reader: GITHUB_ORGS split on commas with spaces, blanks and repeats dropped, else the one login in GITHUB_ORG", () => {
    expect(
      [
        { GITHUB_ORGS: " Beta-Org, ACME ,,", GITHUB_ORG: "acme" },
        { GITHUB_ORGS: "acme,globex" },
        { GITHUB_ORGS: "Acme,globex,ACME, acme" },
        { GITHUB_ORG: " Acme " },
      ].map(githubOrgs),
    ).toEqual([
      ["beta-org", "acme"],
      ["acme", "globex"],
      ["acme", "globex"],
      ["acme"],
    ]);
  });

  it.each([undefined, "", "   ", " , ,"])(
    "falls back to GITHUB_ORG when GITHUB_ORGS is %j",
    (listed) => {
      expect(githubOrgs({ GITHUB_ORGS: listed, GITHUB_ORG: "Acme" })).toEqual([
        "acme",
      ]);
    },
  );

  it.each([{}, { GITHUB_ORGS: " , ," }, { GITHUB_ORG: "  " }])(
    "is empty when neither variable names an organization: %j",
    (env) => {
      expect(githubOrgs(env)).toEqual([]);
    },
  );
});

describe("servesGithubOrg", () => {
  it("finds a login in the list without regard to letter case and refuses one outside it", () => {
    const env = { GITHUB_ORGS: "Acme, Globex" };

    expect(
      ["acme", "GLOBEX", "initech", ""].map((login) =>
        servesGithubOrg(env, login),
      ),
    ).toEqual([true, true, false, false]);
  });

  it("serves no organization when neither variable names one", () => {
    expect(servesGithubOrg({ GITHUB_ORGS: " , ," }, "acme")).toEqual(false);
  });
});

describe("hasExplicitGithubOrgs", () => {
  it("is true only when GITHUB_ORGS itself names an organization, with or without GITHUB_ORG", () => {
    expect(
      [
        { GITHUB_ORGS: "acme" },
        { GITHUB_ORGS: "acme,globex", GITHUB_ORG: "acme" },
        { GITHUB_ORG: "acme" },
        { GITHUB_ORGS: "", GITHUB_ORG: "acme" },
        { GITHUB_ORGS: "  ", GITHUB_ORG: "acme" },
        { GITHUB_ORGS: " , ,", GITHUB_ORG: "acme" },
        {},
      ].map(hasExplicitGithubOrgs),
    ).toEqual([true, true, false, false, false, false, false]);
  });
});
