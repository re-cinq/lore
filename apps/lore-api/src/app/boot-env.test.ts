import { describe, it, expect } from "vitest";
import { enforceBootEnv } from "./boot-env.js";

const LONG_TOKEN = "a".repeat(32);

const KEY_REFUSAL =
  "LORE_USER_TOKEN_ENCRYPTION_KEY must decode to 32 bytes: 64 hexadecimal characters (openssl rand -hex 32) or 32 bytes in base64";

const STEP3_ENV = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: "pem-key-material",
  GITHUB_APP_INSTALLATION_ID: "987654",
  GITHUB_APP_CLIENT_ID: "Iv1.app-client-1",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret-1",
  GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret-1",
  GITHUB_OAUTH_CLIENT_ID: "oauth-client-1",
  GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret-1",
  GITHUB_ORG: "acme",
};

const bootWithKey = (key: string | undefined): string => {
  try {
    enforceBootEnv(
      key?.trim()
        ? { ...STEP3_ENV, LORE_USER_TOKEN_ENCRYPTION_KEY: key }
        : { LORE_USER_TOKEN_ENCRYPTION_KEY: key },
    );

    return "started";
  } catch (err) {
    return (err as Error).message;
  }
};

describe("enforceBootEnv", () => {
  it("refuses to boot with a relation moved while the switch-over is not built, and boots with none moved or with the preview named", () => {
    const boot = (env: NodeJS.ProcessEnv): string => {
      try {
        enforceBootEnv(env);

        return "booted";
      } catch (err) {
        return (err as Error).message;
      }
    };

    expect([
      boot({}),
      boot({ LORE_UTOPIA_EDGE_RELATIONS: "covers:edges" }),
      boot({
        LORE_UTOPIA_EDGE_RELATIONS: "covers:edges",
        LORE_UTOPIA_EDGE_PREVIEW: "1",
      }),
      boot({
        LORE_UTOPIA_EDGE_RELATIONS: "contains:edges",
        LORE_UTOPIA_EDGE_PREVIEW: "1",
      }),
    ]).toEqual([
      "booted",
      "LORE_UTOPIA_EDGE_RELATIONS must stay empty: the switch-over that moves a relation and its reads together is not built yet (docs/building-lore/utopia-edge-switchover.md). LORE_UTOPIA_EDGE_PREVIEW=1 allows it on a test deployment",
      "booted",
      "LORE_UTOPIA_EDGE_RELATIONS: contains may not be written as edges; it is one of covers, validated_by, violated_by, implemented_by, decided_by",
    ]);
  });

  it("accepts an environment with no FLOOR_GIT_CREDENTIAL_TOKEN", () => {
    expect(() => enforceBootEnv({})).not.toThrow();
  });

  it("accepts a FLOOR_GIT_CREDENTIAL_TOKEN of exactly 32 characters", () => {
    expect(() =>
      enforceBootEnv({ FLOOR_GIT_CREDENTIAL_TOKEN: LONG_TOKEN }),
    ).not.toThrow();
  });

  it("refuses a FLOOR_GIT_CREDENTIAL_TOKEN of 31 characters", () => {
    expect(() =>
      enforceBootEnv({ FLOOR_GIT_CREDENTIAL_TOKEN: "a".repeat(31) }),
    ).toThrow(
      new Error("FLOOR_GIT_CREDENTIAL_TOKEN must be at least 32 characters"),
    );
  });

  it("refuses the next token of a rotation pair when it is shorter than 32 characters", () => {
    expect(() =>
      enforceBootEnv({ FLOOR_GIT_CREDENTIAL_TOKEN: `${LONG_TOKEN},short` }),
    ).toThrow(
      new Error("FLOOR_GIT_CREDENTIAL_TOKEN must be at least 32 characters"),
    );
  });

  it("accepts a rotation pair of two 32-character tokens with a trailing newline", () => {
    expect(() =>
      enforceBootEnv({
        FLOOR_GIT_CREDENTIAL_TOKEN: `${LONG_TOKEN}, ${"b".repeat(32)}\n`,
      }),
    ).not.toThrow();
  });

  it("refuses to start with a LORE_SHARED_TOKEN_QUIET_DAYS of 0, naming the setting, and starts with 7", () => {
    expect(() => enforceBootEnv({ LORE_SHARED_TOKEN_QUIET_DAYS: "0" })).toThrow(
      "LORE_SHARED_TOKEN_QUIET_DAYS must be a whole number of days, 1 or more",
    );
    expect(() =>
      enforceBootEnv({ LORE_SHARED_TOKEN_QUIET_DAYS: "7" }),
    ).not.toThrow();
  });

  it("refuses a LORE_USER_TOKEN_ENCRYPTION_KEY that does not decode to 32 bytes, naming the setting", () => {
    const keys = [
      "short",
      "ab".repeat(31),
      "ab".repeat(33),
      `${"ab".repeat(32)}\n`,
    ];

    expect(keys.map(bootWithKey)).toEqual(keys.map(() => KEY_REFUSAL));
  });

  it("starts with a LORE_USER_TOKEN_ENCRYPTION_KEY of 64 hex characters or 32 bytes in base64, and with one unset, empty or only whitespace", () => {
    const keys = [
      "0123456789abcdef".repeat(4),
      Buffer.alloc(32, 7).toString("base64"),
      undefined,
      "",
      "  \t ",
    ];

    expect(keys.map(bootWithKey)).toEqual(keys.map(() => "started"));
  });

  it("accepts an empty FLOOR_GIT_CREDENTIAL_TOKEN, which the route answers 503", () => {
    expect(() =>
      enforceBootEnv({ FLOOR_GIT_CREDENTIAL_TOKEN: "" }),
    ).not.toThrow();
  });
});
