import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetOldestAdapter, adapterRefusal } from "./oldest-adapter.js";
import { proxyGetApi } from "./proxy.js";

function answering(status: number, oldest?: string) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ ok: status === 200 }), {
      status,
      headers: oldest ? { "X-Lore-Oldest-Adapter": oldest } : {},
    }),
  );
}

describe("the oldest adapter release lore-api names", () => {
  beforeEach(() => {
    process.env.LORE_API_URL = "https://lore-api.test";
    process.env.LORE_INGEST_TOKEN = "token";
    forgetOldestAdapter();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LORE_API_URL;
    delete process.env.LORE_INGEST_TOKEN;
  });

  it("refuses adapter 2.3.0 after a 200 answer that names 2.4.0", async () => {
    vi.stubGlobal("fetch", answering(200, "2.4.0"));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("2.3.0")).toBe(
      "Lore adapter 2.3.0 is older than 2.4.0, the oldest release this server serves: run `npx -y @re-cinq/lore-mcp@latest setup`, or `setup --local <checkout>` from a checkout of Lore.",
    );
  });

  it("refuses adapter 2.3.0 after a 401 answer that names 2.4.0", async () => {
    vi.stubGlobal("fetch", answering(401, "2.4.0"));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("2.3.0")).toMatch(/2\.3\.0 is older than 2\.4\.0/);
  });

  it("refuses nothing for adapter 2.4.0, equal to the oldest", async () => {
    vi.stubGlobal("fetch", answering(200, "2.4.0"));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("2.4.0")).toBeNull();
  });

  it("refuses nothing for adapter 0.0.0-dev, the build of a checkout", async () => {
    vi.stubGlobal("fetch", answering(200, "2.4.0"));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("0.0.0-dev")).toBeNull();
  });

  it("refuses nothing when no answer carried the header", async () => {
    vi.stubGlobal("fetch", answering(200));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("2.3.0")).toBeNull();
  });

  it("keeps the oldest an earlier answer named when a later answer has no header", async () => {
    vi.stubGlobal("fetch", answering(200, "2.4.0"));
    await proxyGetApi("/api/agent-stats");
    vi.stubGlobal("fetch", answering(200));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal("2.3.0")).toMatch(/older than 2\.4\.0/);
  });

  it("refuses nothing for an adapter that bakes no version", async () => {
    vi.stubGlobal("fetch", answering(200, "2.4.0"));
    await proxyGetApi("/api/agent-stats");

    expect(adapterRefusal(undefined)).toBeNull();
  });

  it("refuses nothing when the fetch throws before any answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await proxyGetApi("/api/agent-stats", { timeoutMs: 100, maxAttempts: 1 });

    expect(adapterRefusal("2.3.0")).toBeNull();
  });
});
