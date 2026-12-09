import { describe, expect, it } from "vitest";
import { askOnboardingWebhook } from "./onboarding-webhook.js";

const TARGET = {
  baseUrl: "http://lore-api.test",
  token: "stations-token",
  timeoutMs: 1,
};

function answering(status: number, body: unknown) {
  const posted: unknown[][] = [];

  return {
    posted,
    deps: {
      target: TARGET,
      post: (target: typeof TARGET, repo: string, githubRepo?: string) => {
        posted.push([
          target.baseUrl,
          target.token,
          repo,
          ...(githubRepo === undefined ? [] : [githubRepo]),
        ]);

        return Promise.resolve({ status, body: JSON.stringify(body) });
      },
    },
  };
}

describe("asking lore-api for the webhook of a first onboarding", () => {
  it("asks lore-api for acme/app's webhook with the stations' own token and answers that it is set", async () => {
    const { deps, posted } = answering(200, {
      ok: true,
      hookId: 7,
      created: true,
    });

    expect({
      answer: await askOnboardingWebhook("acme/app", deps),
      posted,
    }).toEqual({
      answer: { ok: true },
      posted: [["http://lore-api.test", "stations-token", "acme/app"]],
    });
  });

  it("asks lore-api for the webhook of the row acme/app on acme/renamed-app, the name GitHub gives the repository now", async () => {
    const { deps, posted } = answering(200, {
      ok: true,
      hookId: 7,
      created: true,
    });

    await askOnboardingWebhook("acme/app", deps, "acme/renamed-app");

    expect(posted).toEqual([
      [
        "http://lore-api.test",
        "stations-token",
        "acme/app",
        "acme/renamed-app",
      ],
    ]);
  });

  it("answers lore-api's reason and detail when the webhook was not set", async () => {
    const { deps } = answering(200, {
      ok: false,
      reason: "create_failed",
      detail: "Resource not accessible by integration",
    });

    expect(await askOnboardingWebhook("acme/app", deps)).toEqual({
      ok: false,
      reason: "create_failed: Resource not accessible by integration",
    });
  });

  it("answers the status when lore-api refuses the request", async () => {
    const { deps } = answering(403, { error: "repository not allowed" });

    expect(await askOnboardingWebhook("acme/app", deps)).toEqual({
      ok: false,
      reason: "lore-api answered 403",
    });
  });

  it("answers that lore-api does not serve the route when it answers 404, which only a pod of an earlier build does", async () => {
    const { deps } = answering(404, { error: "Not Found" });

    expect(await askOnboardingWebhook("acme/app", deps)).toEqual({
      ok: false,
      reason: "lore-api answered 404",
      routeMissing: true,
    });
  });

  it("answers that lore-api could not be asked on a deployment that names none", async () => {
    const { deps, posted } = answering(200, { ok: true });

    expect({
      answer: await askOnboardingWebhook("acme/app", { ...deps, target: null }),
      posted,
    }).toEqual({
      answer: {
        ok: false,
        reason: "LORE_API_URL is not set, so lore-api could not be asked",
      },
      posted: [],
    });
  });

  it("answers not set for an answer that is no JSON object with ok", async () => {
    const { deps } = answering(200, "fine");

    expect(await askOnboardingWebhook("acme/app", deps)).toEqual({
      ok: false,
      reason: "lore-api's answer could not be read",
    });
  });
});
