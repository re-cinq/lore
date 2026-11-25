import { describe, expect, it } from "vitest";
import { ciAuthMode } from "./ci-auth-mode.js";

describe("ciAuthMode", () => {
  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-445
  it("reads true as identity and false as token, and refuses any other set value naming the setting", () => {
    expect(ciAuthMode({ LORE_CI_IDENTITY_TOKENS: "true" })).toBe("identity");
    expect(ciAuthMode({ LORE_CI_IDENTITY_TOKENS: "false" })).toBe("token");
    expect(() => ciAuthMode({ LORE_CI_IDENTITY_TOKENS: "yes" })).toThrow(
      /LORE_CI_IDENTITY_TOKENS/,
    );
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-446
  it("treats an unset setting with GITHUB_HOST unset as identity", () => {
    expect(ciAuthMode({})).toBe("identity");
    expect(ciAuthMode({ LORE_CI_IDENTITY_TOKENS: "  " })).toBe("identity");
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-447
  it("refuses an unset setting with GITHUB_HOST set, naming the setting", () => {
    expect(() => ciAuthMode({ GITHUB_HOST: "ghe.example.com" })).toThrow(
      /LORE_CI_IDENTITY_TOKENS/,
    );
  });
});
