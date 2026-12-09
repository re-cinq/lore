import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("./webhook-manage.js", () => ({ ensureRepoWebhook: vi.fn() }));

import { ensureRepoWebhook } from "./webhook-manage.js";
import { ensureLoreWebhook } from "./webhook-ensure.js";

const URL = "https://lore-events.gcp.re-cinq.com/api/events";
const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  vi.clearAllMocks();
});

describe("ensureLoreWebhook", () => {
  it("sets the hook on o/new-name, the name GitHub was asked about, signed with the secret of the row stored as o/r", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = "a".repeat(64);
    vi.mocked(ensureRepoWebhook).mockResolvedValue({
      hookId: 5,
      created: true,
    });
    const secretReads: unknown[] = [];
    const pool = {
      query: (_sql: string, params: unknown[]) => {
        secretReads.push(params[0]);

        return Promise.resolve({ rows: [] });
      },
    };

    await ensureLoreWebhook("o/new-name", undefined, pool as never, "o/r");

    expect({
      secretReads: [...new Set(secretReads)],
      hookOn: vi.mocked(ensureRepoWebhook).mock.calls.map((call) => call[0]),
    }).toEqual({ secretReads: ["o/r"], hookOn: ["o/new-name"] });
  });

  it("skips when LORE_WEBHOOK_URL is unset, without touching GitHub", async () => {
    delete process.env.LORE_WEBHOOK_URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "webhook_host_not_configured",
    });
    expect(ensureRepoWebhook).not.toHaveBeenCalled();
  });

  it("skips with webhook_host_not_public for http://localhost:3001/api/webhook/github, without touching GitHub", async () => {
    process.env.LORE_WEBHOOK_URL = "http://localhost:3001/api/webhook/github";
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "webhook_host_not_public",
    });
    expect(ensureRepoWebhook).not.toHaveBeenCalled();
  });

  it("skips with webhook_host_not_public for http://lore-api.lore-api.svc:3001/api/webhook/github, without touching GitHub", async () => {
    process.env.LORE_WEBHOOK_URL =
      "http://lore-api.lore-api.svc:3001/api/webhook/github";
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "webhook_host_not_public",
    });
    expect(ensureRepoWebhook).not.toHaveBeenCalled();
  });

  it("skips with webhook_host_not_public for a localhost URL even when LORE_WEBHOOK_SECRET is unset, without touching GitHub", async () => {
    process.env.LORE_WEBHOOK_URL = "http://localhost:3001/api/webhook/github";
    delete process.env.LORE_WEBHOOK_SECRET;
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "webhook_host_not_public",
    });
    expect(ensureRepoWebhook).not.toHaveBeenCalled();
  });

  it("skips when LORE_WEBHOOK_SECRET is unset, without touching GitHub", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    delete process.env.LORE_WEBHOOK_SECRET;
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "secret_not_configured",
    });
    expect(ensureRepoWebhook).not.toHaveBeenCalled();
  });

  it("ensures the hook with the secret and the required events, push, release and create among them", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    vi.mocked(ensureRepoWebhook).mockResolvedValue({
      hookId: 7,
      created: true,
    });
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: true,
      hookId: 7,
      created: true,
    });
    expect(ensureRepoWebhook).toHaveBeenCalledWith(
      "o/r",
      URL,
      "s3cr3t",
      expect.arrayContaining([
        "pull_request",
        "pull_request_review",
        "issue_comment",
        "issues",
        "repository",
        "push",
        "release",
        "create",
      ]),
    );
  });

  it("reports app_no_webhook_permission on a 403 from GitHub", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    vi.mocked(ensureRepoWebhook).mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "app_no_webhook_permission",
    });
  });

  it("reports ensure_failed with a detail on any other error", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    vi.mocked(ensureRepoWebhook).mockRejectedValue(new Error("network down"));
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "ensure_failed",
      detail: "network down",
    });
  });

  it("falls back to String(err) when the error carries no message", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    vi.mocked(ensureRepoWebhook).mockRejectedValue(new Error(""));
    expect(await ensureLoreWebhook("o/r")).toEqual({
      ok: false,
      reason: "ensure_failed",
      detail: "Error",
    });
  });

  it("stores a sealed secret of its own before ensuring the hook and reuses it on retry, with LORE_WEBHOOK_SECRET unset", async () => {
    const key = "ab".repeat(32);

    process.env.LORE_WEBHOOK_URL = URL;
    delete process.env.LORE_WEBHOOK_SECRET;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = key;
    let stored: string | null = null;
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        if (/^\s*UPDATE/i.test(sql) && stored === null) {
          stored = String(params[1]);
        }

        return { rows: [{ webhook_secret: stored }], rowCount: 1 };
      },
    } as unknown as Parameters<typeof ensureLoreWebhook>[2];
    const sent: string[] = [];
    const storedBeforeCall: Array<string | null> = [];

    vi.mocked(ensureRepoWebhook).mockImplementation(async (_r, _u, secret) => {
      storedBeforeCall.push(stored);
      sent.push(secret);

      return { hookId: 7, created: false };
    });

    await ensureLoreWebhook("o/r", undefined, pool);
    await ensureLoreWebhook("o/r", undefined, pool);

    const { openSecret } = await import("../../outbound/secret-cipher.js");
    const plaintext = openSecret(
      storedBeforeCall[0] ?? "",
      key,
      "webhook secret",
    );

    expect(storedBeforeCall).toEqual([stored, stored]);
    expect(sent).toEqual([plaintext, plaintext]);
  });

  it("falls back to LORE_WEBHOOK_SECRET when the pool holds no row for the repository or LORE_USER_TOKEN_ENCRYPTION_KEY is unset", async () => {
    process.env.LORE_WEBHOOK_URL = URL;
    process.env.LORE_WEBHOOK_SECRET = "s3cr3t";
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
    vi.mocked(ensureRepoWebhook).mockResolvedValue({
      hookId: 7,
      created: false,
    });
    const unlistedPool = {
      query: async () => ({ rows: [], rowCount: 0 }),
    } as unknown as Parameters<typeof ensureLoreWebhook>[2];
    const unlistedOutcome = await ensureLoreWebhook(
      "o/r",
      undefined,
      unlistedPool,
    );

    delete process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;
    const query = vi.fn();
    const unkeyedPool = {
      query,
    } as unknown as Parameters<typeof ensureLoreWebhook>[2];
    const unkeyedOutcome = await ensureLoreWebhook(
      "o/r",
      undefined,
      unkeyedPool,
    );

    const { REQUIRED_EVENTS } =
      await import("@re-cinq/lore-shared/webhook-status.js");

    expect([unlistedOutcome, unkeyedOutcome]).toEqual([
      { ok: true, hookId: 7, created: false },
      { ok: true, hookId: 7, created: false },
    ]);
    expect(query).not.toHaveBeenCalled();
    expect(vi.mocked(ensureRepoWebhook).mock.calls).toEqual([
      ["o/r", URL, "s3cr3t", [...REQUIRED_EVENTS]],
      ["o/r", URL, "s3cr3t", [...REQUIRED_EVENTS]],
    ]);
  });
});
