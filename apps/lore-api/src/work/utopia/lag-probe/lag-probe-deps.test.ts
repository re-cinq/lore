import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { lagProbeSeams, probeLagAfterPost } from "./lag-probe-deps.js";

const NO_POOL = {
  query: async () => Promise.reject(new Error("the pool was read")),
} as unknown as Pool;

const UTOPIA = { UTOPIA_API_URL: "http://utopia", UTOPIA_TOKEN: "utp_pat_x" };

describe("lagProbeSeams", () => {
  it("is null while LORE_UTOPIA_LAG_PROBE is unset, though Utopia is configured", () => {
    expect(lagProbeSeams(NO_POOL, UTOPIA)).toBeNull();
  });

  it("is null with the switch on and no Utopia token to read the graph with", () => {
    expect(
      lagProbeSeams(NO_POOL, {
        LORE_UTOPIA_LAG_PROBE: "true",
        UTOPIA_API_URL: "http://utopia",
      }),
    ).toBeNull();
  });

  it("reads the graph with the switch on and Utopia configured", () => {
    const seams = lagProbeSeams(NO_POOL, {
      ...UTOPIA,
      LORE_UTOPIA_LAG_PROBE: "true",
    });

    expect(Object.keys(seams?.reads ?? {})).toContain("entityDetail");
  });
});

describe("probeLagAfterPost", () => {
  it("resolves without asking for a database while the switch is off", async () => {
    await expect(
      probeLagAfterPost(
        { repo: "o/r", trigger: "lore-ingest", postedAt: 0 },
        UTOPIA,
      ),
    ).resolves.toBeUndefined();
  });
});
