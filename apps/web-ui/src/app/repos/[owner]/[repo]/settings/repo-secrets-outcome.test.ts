import { describe, expect, it } from "vitest";
import { secretsOutcome, settling } from "./repo-secrets-outcome";

const SECRETS = {
  secret_name: "agent-secrets-acme-shop-c566806a55dcd4dd",
  available: true,
  keys: [{ key: "npm-token", state: "set" as const, error: null }],
};
const LISTED = { status: "ok" as const, data: SECRETS };
const CHANGED = {
  status: "ok" as const,
  data: { ok: true as const, skipped_clusters: ["west"] },
};

describe("secretsOutcome", () => {
  it("answers the listed secrets, with no skipped cluster, for a read", () => {
    expect(secretsOutcome(null, LISTED)).toEqual({
      ok: true,
      secrets: SECRETS,
      skipped: [],
    });
  });

  it("answers the clusters a change skipped with the secrets as they read after it", () => {
    expect(secretsOutcome(CHANGED, LISTED)).toEqual({
      ok: true,
      secrets: SECRETS,
      skipped: ["west"],
    });
  });

  it("answers a refused change's own reason", () => {
    const refused = {
      status: "error" as const,
      code: 409,
      message: "no live cluster has reported a sealing key",
    };

    expect(secretsOutcome(refused, LISTED)).toEqual({
      ok: false,
      said: "no live cluster has reported a sealing key",
    });
  });

  it.each([
    {
      code: 403,
      said: "Only a maintainer or an admin of this repository can see and set its secrets.",
    },
    {
      code: 503,
      said: "Secrets cannot be set from Lore on this install: its floor does not offer it.",
    },
  ])("says who may, or what is missing, for a $code", ({ code, said }) => {
    const refused = { status: "error" as const, code, message: "refused" };

    expect(secretsOutcome(null, refused)).toEqual({ ok: false, said });
  });

  it("says the Lore API is not configured when it is not", () => {
    expect(secretsOutcome(null, { status: "unconfigured" })).toEqual({
      ok: false,
      said: "The Lore API is not configured.",
    });
  });
});

describe("settling", () => {
  it.each([
    { state: "setting" as const, expected: true },
    { state: "removing" as const, expected: true },
    { state: "set" as const, expected: false },
    { state: "failed" as const, expected: false },
  ])("is $expected for a key that is $state", ({ state, expected }) => {
    const secrets = {
      ...SECRETS,
      keys: [{ key: "npm-token", state, error: null }],
    };

    expect(settling(secrets)).toBe(expected);
  });
});
