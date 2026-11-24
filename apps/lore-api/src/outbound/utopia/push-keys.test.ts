import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openSecret } from "../secret-cipher.js";
import {
  openPushKey,
  pushKeyCipherKey,
  pushKeySealingKey,
  resetPushKeySealing,
  sealPushKey,
  startSealingNewPushKeys,
} from "./push-keys.js";

const CIPHER_KEY = "0123456789abcdef".repeat(4);

describe("push keys at rest", () => {
  beforeEach(startSealingNewPushKeys);
  afterEach(resetPushKeySealing);
  it("seals utp_secret into a v1 value that holds no part of it and opens it back under the same key", () => {
    const sealed = sealPushKey("utp_secret", CIPHER_KEY);

    expect(sealed).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/);
    expect(sealed).not.toContain("secret");
    expect(openPushKey(sealed, CIPHER_KEY)).toBe("utp_secret");
  });

  it("seals with the cipher of the stored token pairs, so a sealed push key opens there and fails under another key", () => {
    const sealed = sealPushKey("utp_secret", CIPHER_KEY);

    expect(openSecret(sealed, CIPHER_KEY, "token pair")).toBe("utp_secret");
    expect(() => openPushKey(sealed, "fedcba9876543210".repeat(4))).toThrow(
      /unable to authenticate data/i,
    );
  });

  it("answers a push key stored in plain text before keys were sealed as it is, with the key set or not", () => {
    expect([
      openPushKey("utp_old", CIPHER_KEY),
      openPushKey("utp_old", undefined),
    ]).toEqual(["utp_old", "utp_old"]);
  });

  it("stores the push key as Utopia gave it when LORE_USER_TOKEN_ENCRYPTION_KEY is unset, empty or only whitespace", () => {
    const keys = [undefined, "", "  \t "].map((key) =>
      pushKeySealingKey({ LORE_USER_TOKEN_ENCRYPTION_KEY: key }),
    );

    expect(keys.map((key) => sealPushKey("utp_k", key))).toEqual([
      "utp_k",
      "utp_k",
      "utp_k",
    ]);
  });

  it("stores new push keys as Utopia gave them under LORE_UTOPIA_PUSH_KEYS_PLAIN 1 and still opens a sealed one", () => {
    const env = {
      LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY,
      LORE_UTOPIA_PUSH_KEYS_PLAIN: "1",
    };
    const sealed = sealPushKey("utp_secret", CIPHER_KEY);

    expect(sealPushKey("utp_k", pushKeySealingKey(env))).toBe("utp_k");
    expect(openPushKey(sealed, pushKeyCipherKey(env))).toBe("utp_secret");
  });

  it("stores new push keys as Utopia gave them until sealing has started in this process, and sealed after", () => {
    const env = { LORE_USER_TOKEN_ENCRYPTION_KEY: CIPHER_KEY };

    resetPushKeySealing();
    const before = pushKeySealingKey(env);

    startSealingNewPushKeys();

    expect({ before, after: pushKeySealingKey(env) }).toEqual({
      before: undefined,
      after: CIPHER_KEY,
    });
  });

  it("refuses to open a sealed push key when LORE_USER_TOKEN_ENCRYPTION_KEY is not set", () => {
    const sealed = sealPushKey("utp_secret", CIPHER_KEY);

    expect(() => openPushKey(sealed, undefined)).toThrow(
      "a stored Utopia push key is encrypted and LORE_USER_TOKEN_ENCRYPTION_KEY is not set",
    );
  });
});
