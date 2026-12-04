import { describe, it, expect } from "vitest";
import { RepoWebhook } from "./repo-webhook.js";
import {
  REQUIRED_EVENTS,
  type RepoHook,
} from "../../../domain/webhook-status.js";

const URL = "https://lore-events.gcp.re-cinq.com/api/events";

const loreHook: RepoHook = {
  id: 7,
  active: true,
  events: [...REQUIRED_EVENTS],
  config: { url: URL },
  last_response: { code: 200, status: "active" },
};

function hooksOf(byRepo: Record<string, RepoHook[]>, asked: string[] = []) {
  return {
    listHooks: async (repo: string) => {
      asked.push(repo);

      return byRepo[repo] ?? [];
    },
  };
}

function failingWith(status: number) {
  return {
    listHooks: async (): Promise<RepoHook[]> => {
      throw Object.assign(new Error(`GitHub answered ${status}`), { status });
    },
  };
}

describe("RepoWebhook status", () => {
  it("answers configured with hook 7 for re-cinq/lore, asking GitHub for re-cinq/lore's hooks alone", async () => {
    const asked: string[] = [];
    const webhook = new RepoWebhook(
      "re-cinq/lore",
      hooksOf({ "re-cinq/lore": [loreHook] }, asked),
    );

    expect({ status: await webhook.status(URL), asked }).toEqual({
      status: {
        state: "configured",
        canonicalUrl: URL,
        hookId: 7,
        url: URL,
        events: [...REQUIRED_EVENTS],
        active: true,
        lastCode: 200,
      },
      asked: ["re-cinq/lore"],
    });
  });

  it("answers missing for re-cinq/lore when only re-cinq/other carries Lore's hook", async () => {
    const webhook = new RepoWebhook(
      "re-cinq/lore",
      hooksOf({ "re-cinq/other": [loreHook] }),
    );

    expect(await webhook.status(URL)).toEqual({
      state: "missing",
      canonicalUrl: URL,
    });
  });

  it("answers unknown, webhook_host_not_configured, and lists no hooks when no events URL is set", async () => {
    const asked: string[] = [];
    const webhook = new RepoWebhook("re-cinq/lore", hooksOf({}, asked));

    expect({ status: await webhook.status(""), asked }).toEqual({
      status: {
        state: "unknown",
        canonicalUrl: "",
        reason: "webhook_host_not_configured",
      },
      asked: [],
    });
  });

  it("answers unknown, webhook_host_not_public, and lists no hooks for an events URL on localhost", async () => {
    const asked: string[] = [];
    const webhook = new RepoWebhook("re-cinq/lore", hooksOf({}, asked));
    const local = "http://localhost:3001/api/events";

    expect({ status: await webhook.status(local), asked }).toEqual({
      status: {
        state: "unknown",
        canonicalUrl: local,
        reason: "webhook_host_not_public",
      },
      asked: [],
    });
  });

  it("answers unknown, app_no_webhook_permission, when GitHub refuses the hook list with 403", async () => {
    const webhook = new RepoWebhook("re-cinq/lore", failingWith(403));

    expect(await webhook.status(URL)).toEqual({
      state: "unknown",
      canonicalUrl: URL,
      reason: "app_no_webhook_permission",
    });
  });

  it("answers unknown, read_failed, when GitHub answers the hook list with 502", async () => {
    const webhook = new RepoWebhook("re-cinq/lore", failingWith(502));

    expect(await webhook.status(URL)).toEqual({
      state: "unknown",
      canonicalUrl: URL,
      reason: "read_failed",
    });
  });
});
