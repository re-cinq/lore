import { afterEach, describe, expect, it, vi } from "vitest";

const owed = vi.hoisted(() => [] as string[]);

vi.mock("../../../outbound/utopia/coverage-mirror-parts.js", () => ({
  oweReportPart: async (_pool: unknown, repo: string) => {
    owed.push(repo);
  },
}));

vi.mock("@re-cinq/lore-server-core/platform/db.js", () => ({
  getPool: () => ({}),
}));

import { defaultDeps } from "./ingest-delta-deps.js";

afterEach(() => {
  vi.unstubAllEnvs();
  owed.length = 0;
});

describe("the part of a test report lore-api owes Utopia", () => {
  it("is not kept for re-cinq/lore on a deployment with no Utopia, and is kept once Utopia is configured", async () => {
    const delta = { commit: "c".repeat(40), seq: 1, total: 1 };

    vi.stubEnv("UTOPIA_API_URL", "");
    await defaultDeps().oweReportPart("re-cinq/lore", delta);
    const withoutUtopia = [...owed];

    vi.stubEnv("UTOPIA_API_URL", "http://utopia.test");
    await defaultDeps().oweReportPart("re-cinq/lore", delta);

    expect({ withoutUtopia, owed }).toEqual({
      withoutUtopia: [],
      owed: ["re-cinq/lore"],
    });
  });
});
