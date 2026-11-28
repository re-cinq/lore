import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("../../../work/webhook/webhook-manage.js", () => ({
  listRepoWebhooks: vi.fn(),
}));
vi.mock("../../../work/webhook/webhook-ensure.js", () => ({
  ensureLoreWebhook: vi.fn(),
}));
vi.mock("../../http/acting-env.js", () => ({
  actingEnv: vi.fn(async () => undefined),
}));
vi.mock("@re-cinq/lore-shared/project/lib/platform-github-auth.js", () => ({
  buildOctokit: vi.fn(() => ({ actingAs: "person" })),
}));

import { listRepoWebhooks } from "../../../work/webhook/webhook-manage.js";
import { ensureLoreWebhook } from "../../../work/webhook/webhook-ensure.js";
import { actingEnv } from "../../http/acting-env.js";

const URL = "https://lore-events.gcp.re-cinq.com/api/events";
const originalEnv = { ...process.env };

const goodHook = {
  id: 7,
  active: true,
  events: [
    "pull_request",
    "pull_request_review",
    "pull_request_review_comment",
    "issue_comment",
    "issues",
    "repository",
    "push",
    "release",
    "create",
    "check_suite",
  ],
  config: { url: URL },
  last_response: { code: 200, status: "ok" },
};

const inject = (method: "GET" | "POST", url: string) =>
  buildServer(() => makePool() as any).inject({ method, url, headers: AUTH });

describe("GET /api/repos/:o/:r/webhook", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns unknown when LORE_WEBHOOK_URL is not configured", async () => {
    delete process.env.LORE_WEBHOOK_URL;
    const res = await inject("GET", "/api/repos/o/r/webhook");

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({
      state: "unknown",
      reason: "webhook_host_not_configured",
    });
  });

  it("answers unknown with webhook_host_not_public for http://localhost:3001/api/webhook/github without listing the repo's hooks", async () => {
    process.env.LORE_WEBHOOK_URL = "http://localhost:3001/api/webhook/github";
    const res = await inject("GET", "/api/repos/o/r/webhook");

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({
      state: "unknown",
      canonicalUrl: "http://localhost:3001/api/webhook/github",
      reason: "webhook_host_not_public",
    });
    expect(listRepoWebhooks).not.toHaveBeenCalled();
  });

  it("classifies the repo's hooks against the canonical URL", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(listRepoWebhooks).mockResolvedValue([goodHook] as any);
    const res = await inject("GET", "/api/repos/o/r/webhook");

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({
      state: "configured",
      hookId: 7,
      canonicalUrl: URL,
    });
  });

  it("degrades to unknown when the App lacks the webhook permission (403)", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(listRepoWebhooks).mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    const res = await inject("GET", "/api/repos/o/r/webhook");

    expect(res.result).toMatchObject({
      state: "unknown",
      reason: "app_no_webhook_permission",
    });
  });
});

describe("POST /api/repos/:o/:r/webhook/ensure", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_REPOSITORY_MOVES = "true";
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("maps a secret_not_configured skip to 503", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "secret_not_configured",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(503);
  });

  it("maps an app_no_webhook_permission skip to 403", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "app_no_webhook_permission",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(403);
  });

  it("ensures the hook then returns the fresh status", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: false,
    });
    vi.mocked(listRepoWebhooks).mockResolvedValue([goodHook] as any);
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(ensureLoreWebhook).toHaveBeenCalledWith(
      "o/r",
      undefined,
      expect.anything(),
    );
    expect(res.result).toMatchObject({ state: "configured" });
  });

  it("reads the fresh status with the same client it ensured with", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(actingEnv).mockResolvedValueOnce({});
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: false,
    });
    vi.mocked(listRepoWebhooks).mockResolvedValue([goodHook] as any);
    await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(vi.mocked(listRepoWebhooks).mock.calls[0]?.[1]).toBe(
      vi.mocked(ensureLoreWebhook).mock.calls[0]?.[1],
    );
  });

  it("maps a webhook_host_not_configured skip to 503", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "webhook_host_not_configured",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(503);
    expect(res.result).toEqual({ error: "LORE_WEBHOOK_URL not configured" });
  });

  it("maps a webhook_host_not_public skip to 503 naming LORE_WEBHOOK_URL", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "webhook_host_not_public",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(503);
    expect(res.result).toEqual({
      error: "LORE_WEBHOOK_URL is not a URL GitHub can reach",
    });
  });

  it("maps an unmapped skip reason to 500 with its detail", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "ensure_failed",
      detail: "octokit exploded",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "octokit exploded" });
  });

  it("maps an unmapped skip reason with no detail to a generic 500 message", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "ensure_failed",
    });
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "webhook ensure failed" });
  });

  it("returns 500 when the post-ensure webhook listing throws", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: false,
    });
    vi.mocked(listRepoWebhooks).mockRejectedValue(new Error("listing failed"));
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "listing failed" });
  });

  it("falls back to String(err) when the post-ensure listing throws an empty-message Error", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: false,
    });
    vi.mocked(listRepoWebhooks).mockRejectedValue(new Error(""));
    const res = await inject("POST", "/api/repos/o/r/webhook/ensure");

    expect(res.statusCode).toBe(500);
    expect(res.result).toEqual({ error: "Error" });
  });
});
