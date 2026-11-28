import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL_REQUIRED_REASON } from "../outbound/boot-env.js";
import { requestPlan } from "./plan-api.js";

describe("requestPlan refusals", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("refuses a plan write without LORE_API_URL and sends nothing", async () => {
    vi.stubEnv("LORE_API_URL", "");
    const fetchSpy = vi.fn();

    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      requestPlan("p1/items", { method: "POST", body: { title: "x" } }),
    ).rejects.toThrow(API_URL_REQUIRED_REASON);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fails the visit when lore-api answers a non-2xx", async () => {
    vi.stubEnv("LORE_API_URL", "http://lore-api.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );

    await expect(requestPlan("p1", { method: "GET" })).rejects.toThrow(
      "GET /api/plans/p1 failed: 500",
    );
  });
});
