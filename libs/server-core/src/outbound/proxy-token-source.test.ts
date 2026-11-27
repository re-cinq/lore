import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { proxyGetApi, setApiTokenSource } from "./proxy.js";

describe("proxy api token source", () => {
  beforeEach(() => {
    process.env.LORE_API_URL = "https://lore-api.test";
    process.env.LORE_INGEST_TOKEN = "legacy-token";
  });

  afterEach(() => {
    setApiTokenSource(null);
    vi.restoreAllMocks();
    delete process.env.LORE_API_URL;
    delete process.env.LORE_INGEST_TOKEN;
  });

  it("sends the token source's token instead of LORE_INGEST_TOKEN once one is set", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });

    global.fetch = fetchMock as typeof fetch;
    setApiTokenSource(async () => "session-token");

    await proxyGetApi("/api/repos");

    const init = fetchMock.mock.calls[0][1] as RequestInit;

    expect(init.headers).toEqual({ Authorization: "Bearer session-token" });
  });
});
