import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "./server.js";

describe("stations GET /healthz when LORE_API_URL is missing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers 200 degraded naming LORE_API_URL on GET /healthz when Postgres is reachable and LORE_API_URL is empty", async () => {
    vi.stubEnv("LORE_API_URL", "");

    const response = await buildServer({
      isDbAvailable: async () => true,
    }).inject({
      method: "GET",
      url: "/healthz",
    });
    const body = (response.result ?? {}) as {
      status?: string;
      reason?: string;
    };

    expect({
      statusCode: response.statusCode,
      status: body.status,
      reason: body.reason,
    }).toEqual({
      statusCode: 200,
      status: "degraded",
      reason: expect.stringMatching(/LORE_API_URL/),
    });
  });

  it("answers 200 ok on GET /healthz when Postgres is reachable and LORE_API_URL is set", async () => {
    vi.stubEnv(
      "LORE_API_URL",
      "http://lore-api.lore-api.svc.cluster.local:3000",
    );

    const response = await buildServer({
      isDbAvailable: async () => true,
    }).inject({
      method: "GET",
      url: "/healthz",
    });
    const body = (response.result ?? {}) as { status?: string };

    expect({
      statusCode: response.statusCode,
      status: body.status,
    }).toEqual({
      statusCode: 200,
      status: "ok",
    });
  });

  it("answers 503 error on GET /healthz when Postgres is unreachable even when LORE_API_URL is empty", async () => {
    vi.stubEnv("LORE_API_URL", "");

    const response = await buildServer({
      isDbAvailable: async () => false,
    }).inject({
      method: "GET",
      url: "/healthz",
    });
    const body = (response.result ?? {}) as {
      status?: string;
      reason?: string;
    };

    expect({
      statusCode: response.statusCode,
      status: body.status,
      reason: body.reason,
    }).toEqual({
      statusCode: 503,
      status: "error",
      reason: "database connection failed",
    });
  });

  it("answers 200 degraded naming LORE_API_URL on GET /healthz when LORE_API_URL is unset altogether", async () => {
    vi.stubEnv("LORE_API_URL", undefined);

    const response = await buildServer({
      isDbAvailable: async () => true,
    }).inject({ method: "GET", url: "/healthz" });
    const body = (response.result ?? {}) as {
      status?: string;
      reason?: string;
    };

    expect({
      statusCode: response.statusCode,
      status: body.status,
      reason: body.reason,
    }).toEqual({
      statusCode: 200,
      status: "degraded",
      reason: expect.stringMatching(/LORE_API_URL/),
    });
  });

  it("never answers 200 on GET /healthz when the database probe throws", async () => {
    vi.stubEnv(
      "LORE_API_URL",
      "http://lore-api.lore-api.svc.cluster.local:3000",
    );

    const response = await buildServer({
      isDbAvailable: async () => {
        throw new Error("probe blew up");
      },
    }).inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(500);
  });
});
