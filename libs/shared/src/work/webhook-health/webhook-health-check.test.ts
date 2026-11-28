import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryWebhookActivity } from "../../outbound/project/events/webhook-activity-memory.js";
import {
  checkWebhookHealth,
  resetWebhookHealth,
  watchWebhookHealth,
  webhookProblem,
} from "./webhook-health-check.js";

beforeEach(() => resetWebhookHealth());

describe("webhookProblem", () => {
  it("holds the no-webhook problem after a check with one onboarded repository and a last GitHub event 25 hours old", async () => {
    const activity = new InMemoryWebhookActivity();

    activity.record({
      eventName: "github.push",
      source: "github",
      repo: "re-cinq/app",
      capturedAt: new Date("2026-11-26T23:00:00Z"),
    });

    await checkWebhookHealth({
      activity,
      onboardedRepos: async () => 1,
      now: () => new Date("2026-11-28T00:00:00Z"),
    });

    expect(webhookProblem()).toEqual(
      "no webhook from GitHub in the last 24 hours (the last arrived 2026-11-26T23:00:00.000Z) while 1 repository is onboarded: check the GitHub App's Recent deliveries",
    );
  });

  it("holds the problem once watchWebhookHealth resolves, and logs it with the lore-api prefix", async () => {
    const activity = new InMemoryWebhookActivity();

    activity.record({
      eventName: "github.push",
      source: "github",
      repo: "re-cinq/app",
      capturedAt: new Date("2026-11-26T23:00:00Z"),
    });
    const lines: string[] = [];
    const log = (line: string) => {
      lines.push(line);
    };

    const stop = await watchWebhookHealth({
      activity,
      onboardedRepos: async () => 1,
      now: () => new Date("2026-11-28T00:00:00Z"),
      log,
    });

    stop();

    const sentence =
      "no webhook from GitHub in the last 24 hours (the last arrived 2026-11-26T23:00:00.000Z) while 1 repository is onboarded: check the GitHub App's Recent deliveries";

    expect({ problem: webhookProblem(), lines }).toEqual({
      problem: sentence,
      lines: [`[lore-api] ${sentence}`],
    });
  });
});
