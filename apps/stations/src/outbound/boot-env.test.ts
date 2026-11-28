import { describe, expect, it } from "vitest";
import { API_URL_REQUIRED_REASON, enforceBootEnv } from "./boot-env.js";

const FLOOR = { FLOOR_API_URL: "http://floor.test", FLOOR_SERVICE_TOKEN: "t" };
const API = { LORE_API_URL: "http://lore-api.lore-api.svc.cluster.local:3000" };

describe("enforceBootEnv", () => {
  it("refuses a floor-configured env with an empty LORE_API_URL, naming the variable", () => {
    expect(() => enforceBootEnv({ ...FLOOR, LORE_API_URL: "" })).toThrow(
      API_URL_REQUIRED_REASON,
    );
    expect(API_URL_REQUIRED_REASON).toContain("LORE_API_URL");
  });

  it("starts when the floor and LORE_API_URL are both set", () => {
    expect(() => enforceBootEnv({ ...FLOOR, ...API })).not.toThrow();
  });

  it("starts when no floor is configured", () => {
    expect(() => enforceBootEnv({})).not.toThrow();
  });

  it("refuses a floor-configured env where LORE_API_URL is absent altogether", () => {
    expect(() => enforceBootEnv({ ...FLOOR })).toThrow(API_URL_REQUIRED_REASON);
  });
});
