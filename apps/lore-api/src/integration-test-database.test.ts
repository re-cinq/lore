import { afterEach, describe, expect, it, vi } from "vitest";
import refuseWithoutTestDatabase from "./integration-test-database.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the integration suite's global setup", () => {
  it("stops the run when LORE_DB_NAME=lore and LORE_TEST_DATABASE is unset", () => {
    vi.stubEnv("LORE_TEST_DATABASE", "");
    vi.stubEnv("LORE_DB_NAME", "lore");

    expect(() => refuseWithoutTestDatabase()).toThrow(/LORE_TEST_DATABASE=1/);
  });

  it("lets the run start when LORE_TEST_DATABASE=1", () => {
    vi.stubEnv("LORE_TEST_DATABASE", "1");
    vi.stubEnv("LORE_DB_NAME", "lore");

    expect(refuseWithoutTestDatabase()).toBeUndefined();
  });
});
