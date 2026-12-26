// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getMe = vi.fn();
const getRepo = vi.fn();

vi.mock("./lib/api/auth", () => ({ getMe }));
vi.mock("./lib/api/repos", () => ({ getRepo }));

const { default: middleware, config } = await import("./middleware");
const { unstable_doesMiddlewareMatch: guards } =
  await import("next/experimental/testing/server");

beforeEach(() => {
  vi.clearAllMocks();
  getRepo.mockResolvedValue({ status: "error", message: "none", code: 404 });
});

describe("who may open /scorecard", () => {
  it("runs the session middleware for /scorecard", () => {
    expect(guards({ config, url: "/scorecard" })).toBe(true);
  });

  it("lets any signed-in viewer who passes middleware on /analytics and /spend pass through to /scorecard as well", async () => {
    getMe.mockResolvedValue({ status: "ok", data: { login: "viewer" } });

    const outcomes = await Promise.all(
      ["/analytics", "/spend", "/scorecard"].map((pathname) =>
        runMiddleware(pathname, "viewer-tok"),
      ),
    );

    expect({
      outcomes,
      repoChecks: getRepo.mock.calls.length,
    }).toEqual({
      outcomes: [
        { status: 200, next: "1", location: null },
        { status: 200, next: "1", location: null },
        { status: 200, next: "1", location: null },
      ],
      repoChecks: 0,
    });
  });

  it("requires no role or permission beyond the read-scoped session used by Analytics and Spend in middleware or OpenAPI", async () => {
    getMe.mockResolvedValue({ status: "ok", data: { login: "viewer" } });

    const middlewareOutcome = await runMiddleware("/scorecard", "viewer-tok");
    const openApiSummary = readInsightsOpenApiSecurity();

    expect({
      middlewareOutcome,
      repoChecks: getRepo.mock.calls.length,
      openApiSummary,
    }).toEqual({
      middlewareOutcome: { status: 200, next: "1", location: null },
      repoChecks: 0,
      openApiSummary: {
        scorecardMethods: ["get"],
        analyticsOverview: {
          security: [{ bearerAuth: [] }],
          scope: "read",
          extensions: ["x-rate-limit-bucket", "x-required-scope"],
        },
        spendWindow: {
          security: [{ bearerAuth: [] }],
          scope: "read",
          extensions: ["x-rate-limit-bucket", "x-required-scope"],
        },
        scorecard: {
          security: [{ bearerAuth: [] }],
          scope: "read",
          extensions: ["x-rate-limit-bucket", "x-required-scope"],
        },
      },
    });
  });

  it("sends a viewer with no session cookie to sign in without asking lore-api", async () => {
    const response = await middleware(pageRequest("/scorecard"));

    expect({
      status: response.status,
      location: response.headers.get("location"),
      next: response.headers.get("x-middleware-next"),
      asked: getMe.mock.calls.length,
    }).toEqual({
      status: 307,
      location: "https://lore.example.com/auth/signin?next=%2Fscorecard",
      next: null,
      asked: 0,
    });
  });

  it("sends a made-up session cookie lore-api refuses to sign in and drops it", async () => {
    getMe.mockResolvedValue({ status: "error", message: "no", code: 401 });

    const response = await middleware(pageRequest("/scorecard", "made-up"));

    expect({
      status: response.status,
      location: response.headers.get("location"),
      next: response.headers.get("x-middleware-next"),
      cookie: response.headers.get("set-cookie"),
      askedWith: getMe.mock.calls[0]?.[0]?.token,
    }).toEqual({
      status: 307,
      location: "https://lore.example.com/auth/signin?next=%2Fscorecard",
      next: null,
      cookie: expect.stringMatching(/^lore_session=;/),
      askedWith: "made-up",
    });
  });

  it("lets nothing through to /scorecard when lore-api cannot check the session", async () => {
    getMe.mockResolvedValue({ status: "error", message: "down" });

    const response = await middleware(pageRequest("/scorecard", "tok"));

    expect({
      status: response.status,
      next: response.headers.get("x-middleware-next"),
    }).toEqual({ status: 503, next: null });
  });
});

async function runMiddleware(pathname: string, cookie?: string) {
  const response = await middleware(pageRequest(pathname, cookie));

  return {
    status: response.status,
    next: response.headers.get("x-middleware-next"),
    location: response.headers.get("location"),
  };
}

function pageRequest(pathname: string, cookie?: string): NextRequest {
  return new NextRequest(`https://lore.example.com${pathname}`, {
    method: "GET",
    headers: {
      "x-forwarded-proto": "https",
      "x-forwarded-host": "lore.example.com",
      ...(cookie ? { cookie: `lore_session=${cookie}` } : {}),
    },
  });
}

type OpenApiPaths = Record<string, Record<string, Record<string, unknown>>>;

function readInsightsOpenApiSecurity() {
  const openApiPath = fileURLToPath(
    new URL("../../lore-api/openapi.json", import.meta.url),
  );
  const spec = JSON.parse(readFileSync(openApiPath, "utf8")) as {
    paths: OpenApiPaths;
  };

  return {
    scorecardMethods: Object.keys(spec.paths["/api/analytics/scorecard"]),
    analyticsOverview: describeGetSecurity(
      getOperationOf(spec.paths, "/api/analytics-overview"),
    ),
    spendWindow: describeGetSecurity(
      getOperationOf(spec.paths, "/api/analytics/spend-window"),
    ),
    scorecard: describeGetSecurity(
      getOperationOf(spec.paths, "/api/analytics/scorecard"),
    ),
  };
}

function getOperationOf(paths: OpenApiPaths, routePath: string) {
  return paths[routePath].get;
}

function describeGetSecurity(operation: Record<string, unknown>) {
  return {
    security: operation.security,
    scope: operation["x-required-scope"],
    extensions: Object.keys(operation)
      .filter((key) => key.startsWith("x-"))
      .sort(),
  };
}
