import { describe, expect, it } from "vitest";
import { enforceBootEnv } from "./boot-env.js";

describe("CI auth mode boot environment check (FR-445, FR-446, FR-447)", () => {
  it("refuses to start when LORE_CI_IDENTITY_TOKENS is unset or whitespace and GITHUB_HOST is set, naming LORE_CI_IDENTITY_TOKENS", () => {
    expect(() => enforceBootEnv({ GITHUB_HOST: "github.example.com" })).toThrow(
      /LORE_CI_IDENTITY_TOKENS/,
    );
    expect(() =>
      enforceBootEnv({
        GITHUB_HOST: "github.example.com",
        LORE_CI_IDENTITY_TOKENS: "   ",
      }),
    ).toThrow(/LORE_CI_IDENTITY_TOKENS/);
  });

  it("refuses to start when LORE_CI_IDENTITY_TOKENS is set to a value other than true or false, naming LORE_CI_IDENTITY_TOKENS", () => {
    expect(() => enforceBootEnv({ LORE_CI_IDENTITY_TOKENS: "yes" })).toThrow(
      /LORE_CI_IDENTITY_TOKENS/,
    );
    expect(() => enforceBootEnv({ LORE_CI_IDENTITY_TOKENS: "1" })).toThrow(
      /LORE_CI_IDENTITY_TOKENS/,
    );
  });

  it("starts when LORE_CI_IDENTITY_TOKENS is true or false, or both LORE_CI_IDENTITY_TOKENS and GITHUB_HOST are unset", () => {
    expect(() =>
      enforceBootEnv({
        LORE_CI_IDENTITY_TOKENS: "true",
        GITHUB_HOST: "github.example.com",
      }),
    ).not.toThrow();
    expect(() =>
      enforceBootEnv({
        LORE_CI_IDENTITY_TOKENS: "false",
        GITHUB_HOST: "github.example.com",
      }),
    ).not.toThrow();
    expect(() => enforceBootEnv({})).not.toThrow();
  });
});
