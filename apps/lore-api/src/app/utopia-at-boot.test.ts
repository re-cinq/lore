import { describe, it, expect, vi, afterEach } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  pushKeySealingKey,
  resetPushKeySealing,
  sealPushKey,
} from "../outbound/utopia/push-keys.js";
import {
  checkUtopiaBasesAtBoot,
  pushKeyDelaySeconds,
  settleUtopiaPushKeysAtBoot,
} from "./utopia-at-boot.js";

const ENV = {
  UTOPIA_API_URL: "http://127.0.0.1:9",
  UTOPIA_TOKEN: "utp_pat_lore",
  UTOPIA_WORKSPACE_ID: "ws-lore",
};

describe("checkUtopiaBasesAtBoot", () => {
  it("resolves and logs one utopia line when reading Lore's bases fails", async () => {
    const pool = makePool();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    pool.query.mockRejectedValue(new Error("no database"));
    await expect(
      checkUtopiaBasesAtBoot(pool as unknown as Pool, ENV),
    ).resolves.toBeUndefined();

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(/^\[utopia\] cannot check .*no database/),
    ]);
    logged.mockRestore();
  });
});

const CIPHER_KEY = "0123456789abcdef".repeat(4);

const loggedLines = (logged: { mock: { calls: unknown[][] } }) =>
  logged.mock.calls.map(([line]) => String(line));

describe("pushKeyDelaySeconds", () => {
  it("is 120 seconds unless LORE_UTOPIA_SEAL_DELAY_SECONDS names 0 or more", () => {
    expect(
      [undefined, "0", "5", "-1", "soon", " "].map((seconds) =>
        pushKeyDelaySeconds({ LORE_UTOPIA_SEAL_DELAY_SECONDS: seconds }),
      ),
    ).toEqual([120, 0, 5, 120, 120, 120]);
  });

  it("is 120 seconds when LORE_UTOPIA_SEAL_DELAY_SECONDS is longer than the longest timer Node takes", () => {
    expect(
      ["2147483", "2147484", "Infinity"].map((seconds) =>
        pushKeyDelaySeconds({ LORE_UTOPIA_SEAL_DELAY_SECONDS: seconds }),
      ),
    ).toEqual([2147483, 120, 120]);
  });
});

describe("settleUtopiaPushKeysAtBoot", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetPushKeySealing();
  });

  it("keeps new writes plain until the 120 seconds have passed, then seals them", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY };
    const settled = settleUtopiaPushKeysAtBoot(
      makePool() as unknown as Pool,
      env,
    );

    await vi.advanceTimersByTimeAsync(119_999);
    const during = pushKeySealingKey(env);

    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect({ during, after: pushKeySealingKey(env) }).toEqual({
      during: undefined,
      after: CIPHER_KEY,
    });
  });

  it("reads no table when LORE_USER_TOKEN_ENCRYPTION_KEY is not set or only whitespace", async () => {
    const pool = makePool();

    await settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {});
    await settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {
      LORE_USER_TOKEN_ENCRYPTION_KEY: "   ",
      LORE_UTOPIA_SEAL_DELAY_SECONDS: "0",
    });

    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("reads no table until 120 seconds after it starts, then seals and logs the count", async () => {
    vi.useFakeTimers();
    const pool = makePool();
    const settled = settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {
      LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
    });

    await vi.advanceTimersByTimeAsync(119_999);
    const early = pool.connect.mock.calls.length;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect(early).toBe(0);
    expect(pool.connect).toHaveBeenCalledTimes(3);
    expect(loggedLines(logged)).toEqual([
      "[utopia] sealed 0 stored push keys at rest",
    ]);
  });

  it("reads the tables at once when LORE_UTOPIA_SEAL_DELAY_SECONDS is 0", async () => {
    vi.useFakeTimers();
    const pool = makePool();

    vi.spyOn(console, "error").mockImplementation(() => {});
    const settled = settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {
      LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
      LORE_UTOPIA_SEAL_DELAY_SECONDS: "0",
    });

    await vi.advanceTimersByTimeAsync(0);
    await settled;

    expect(pool.connect).toHaveBeenCalledTimes(3);
  });

  it("opens each sealed key back to plain text and logs the count when LORE_UTOPIA_PUSH_KEYS_PLAIN is 1", async () => {
    const pool = makePool();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const sealed = sealPushKey("utp_secret", CIPHER_KEY);

    pool.__client.query.mockImplementation(async (sql: unknown) =>
      String(sql).startsWith("SELECT DISTINCT")
        ? { rows: [{ key: sealed }] }
        : { rows: [], rowCount: String(sql).startsWith("UPDATE") ? 1 : 0 },
    );
    await settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {
      LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
      LORE_UTOPIA_PUSH_KEYS_PLAIN: "1",
      LORE_UTOPIA_SEAL_DELAY_SECONDS: "0",
    });

    expect(
      pool.__client.query.mock.calls
        .filter(([sql]) => String(sql).startsWith("UPDATE"))
        .map(([, params]) => params),
    ).toEqual([
      [sealed, "utp_secret", null],
      [sealed, "utp_secret", null],
      [sealed, "utp_secret", null],
    ]);
    expect(loggedLines(logged)).toEqual([
      "[utopia] opened 3 stored push keys back to plain text",
    ]);
    expect(
      pushKeySealingKey({
        LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
        LORE_UTOPIA_PUSH_KEYS_PLAIN: "1",
      }),
    ).toBeUndefined();
  });

  it("resolves and logs one utopia line when changing the stored push keys fails", async () => {
    const pool = makePool();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    pool.connect.mockRejectedValue(new Error("no database"));
    await expect(
      settleUtopiaPushKeysAtBoot(pool as unknown as Pool, {
        LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
        LORE_UTOPIA_SEAL_DELAY_SECONDS: "0",
      }),
    ).resolves.toBeUndefined();

    expect(loggedLines(logged)).toEqual([
      expect.stringMatching(/^\[utopia\] changing the stored push keys failed/),
    ]);
  });
});
