import { describe, it, expect } from "vitest";
import { webhookHealthProblem } from "./webhook-health.js";

describe("webhookHealthProblem", () => {
  it("reports no webhook from GitHub in 25 hours when one repository is onboarded", () => {
    expect(
      webhookHealthProblem({
        onboardedRepos: 1,
        lastGithubEventAt: new Date("2026-11-26T23:00:00Z"),
        now: new Date("2026-11-28T00:00:00Z"),
      }),
    ).toEqual(
      "no webhook from GitHub in the last 24 hours (the last arrived 2026-11-26T23:00:00.000Z) while 1 repository is onboarded: check the GitHub App's Recent deliveries",
    );
  });

  it("reports nothing when the last webhook arrived 1 hour ago", () => {
    expect(
      webhookHealthProblem({
        onboardedRepos: 1,
        lastGithubEventAt: new Date("2026-11-27T23:00:00Z"),
        now: new Date("2026-11-28T00:00:00Z"),
      }),
    ).toBeNull();
  });

  it("reports nothing before any repository is onboarded, even with no webhook ever", () => {
    expect(
      webhookHealthProblem({
        onboardedRepos: 0,
        lastGithubEventAt: null,
        now: new Date("2026-11-28T00:00:00Z"),
      }),
    ).toBeNull();
  });

  it("reports none has arrived yet while 2 repositories are onboarded", () => {
    expect(
      webhookHealthProblem({
        onboardedRepos: 2,
        lastGithubEventAt: null,
        now: new Date("2026-11-28T00:00:00Z"),
      }),
    ).toEqual(
      "no webhook from GitHub in the last 24 hours (none has arrived yet) while 2 repositories are onboarded: check the GitHub App's Recent deliveries",
    );
  });
});
