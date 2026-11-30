import { afterEach, describe, expect, it, vi } from "vitest";
import { isStationToken, stationMayReach } from "./station-token.js";

describe("station token kind", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-100
  it("recognises only the configured LORE_STATION_TOKEN, and nothing while none is configured", () => {
    vi.stubEnv("LORE_STATION_TOKEN", "station-secret");

    expect([
      isStationToken("station-secret"),
      isStationToken("station-secre"),
      isStationToken("station-secretx"),
    ]).toEqual([true, false, false]);

    vi.stubEnv("LORE_STATION_TOKEN", "");

    expect(isStationToken("")).toBe(false);
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-346
  it("reaches plan routes and listed routes only, by method and path", () => {
    expect([
      stationMayReach("get", "/api/plans/{planId}"),
      stationMayReach("POST", "/api/session-summary"),
      stationMayReach("GET", "/api/session-summary"),
      stationMayReach("GET", "/api/plansible"),
      stationMayReach("GET", "/api/tokens"),
    ]).toEqual([true, true, false, false, false]);
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-346
  it("does not reach GET /api/context, whose POST alone is on the list", () => {
    expect([
      stationMayReach("GET", "/api/context"),
      stationMayReach("POST", "/api/context"),
    ]).toEqual([false, true]);
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-345
  it("reaches GET /api/github/installations, the registry the review script reads, and no other method on it", () => {
    expect([
      stationMayReach("GET", "/api/github/installations"),
      stationMayReach("POST", "/api/github/installations"),
    ]).toEqual([true, false]);
  });
});
