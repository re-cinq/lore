import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "./server.js";

describe("stations server bearer token (FR-348, FR-101)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("authenticates POST /api/stations/{name} with LORE_STATION_TOKEN when LORE_INGEST_TOKEN is unset", async () => {
    vi.stubEnv("LORE_STATION_TOKEN", "station-secret-token");
    vi.stubEnv("LORE_INGEST_TOKEN", undefined);

    const server = buildServer();
    const accepted = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer station-secret-token" },
    });
    const refused = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer wrong-token" },
    });

    expect({
      acceptedStatus: accepted.statusCode,
      refusedStatus: refused.statusCode,
    }).toEqual({
      acceptedStatus: 404,
      refusedStatus: 401,
    });
  });

  it("accepts LORE_STATION_TOKEN in place of LORE_INGEST_TOKEN and refuses LORE_INGEST_TOKEN when both are set", async () => {
    vi.stubEnv("LORE_STATION_TOKEN", "station-secret-token");
    vi.stubEnv("LORE_INGEST_TOKEN", "ingest-secret-token");

    const server = buildServer();
    const stationResponse = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer station-secret-token" },
    });
    const ingestResponse = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer ingest-secret-token" },
    });

    expect({
      stationStatus: stationResponse.statusCode,
      ingestStatus: ingestResponse.statusCode,
    }).toEqual({
      stationStatus: 404,
      ingestStatus: 401,
    });
  });

  it("accepts a rotated LORE_STATION_TOKEN without changing LORE_INGEST_TOKEN", async () => {
    vi.stubEnv("LORE_INGEST_TOKEN", "ingest-secret-token");
    vi.stubEnv("LORE_STATION_TOKEN", "station-token-v1");
    const firstServer = buildServer();
    const firstResponse = await firstServer.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer station-token-v1" },
    });

    vi.stubEnv("LORE_STATION_TOKEN", "station-token-v2");
    const rotatedServer = buildServer();
    const rotatedAccepted = await rotatedServer.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer station-token-v2" },
    });
    const staleRefused = await rotatedServer.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer station-token-v1" },
    });

    expect({
      firstStatus: firstResponse.statusCode,
      rotatedStatus: rotatedAccepted.statusCode,
      staleStatus: staleRefused.statusCode,
    }).toEqual({
      firstStatus: 404,
      rotatedStatus: 404,
      staleStatus: 401,
    });
  });

  it("refuses the ingest token and a caller with no bearer when LORE_STATION_TOKEN is unset, rather than falling back to LORE_INGEST_TOKEN", async () => {
    vi.stubEnv("LORE_STATION_TOKEN", undefined);
    vi.stubEnv("LORE_INGEST_TOKEN", "ingest-secret-token");

    const server = buildServer();
    const ingestResponse = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
      headers: { authorization: "Bearer ingest-secret-token" },
    });
    const anonymousResponse = await server.inject({
      method: "POST",
      url: "/api/stations/not-a-station",
    });

    expect({
      ingestStatus: ingestResponse.statusCode,
      anonymousStatus: anonymousResponse.statusCode,
    }).toEqual({ ingestStatus: 500, anonymousStatus: 500 });
  });

  it("refuses a caller with no bearer token when LORE_STATION_TOKEN is set", async () => {
    vi.stubEnv("LORE_STATION_TOKEN", "station-secret-token");

    const response = await buildServer().inject({
      method: "POST",
      url: "/api/stations/not-a-station",
    });

    expect(response.statusCode).toBe(401);
  });
});
