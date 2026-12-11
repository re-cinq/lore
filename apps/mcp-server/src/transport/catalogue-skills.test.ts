import { describe, it, expect, afterEach, vi } from "vitest";
import { readCatalogue, readServedSkill } from "./catalogue-skills.js";

describe("readCatalogue", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers null when this process has no LORE_API_URL", async () => {
    vi.stubEnv("LORE_API_URL", "");

    expect(await readCatalogue()).toBeNull();
  });
});

describe("readServedSkill", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers unreachable for cli-design when this process has no LORE_API_URL, with and without a pod's bearer", async () => {
    vi.stubEnv("LORE_API_URL", "");

    expect([
      await readServedSkill("cli-design", undefined),
      await readServedSkill("cli-design", "pod-token"),
    ]).toEqual([{ kind: "unreachable" }, { kind: "unreachable" }]);
  });
});
