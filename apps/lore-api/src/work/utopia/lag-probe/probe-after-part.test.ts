import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import type { OwedDelta } from "../../../outbound/utopia/coverage-mirror-parts.js";
import type { ProbedPost } from "./lag-probe.js";
import { mirrorThenProbe } from "./probe-after-part.js";

const RECEIVED = Date.parse("2026-12-11T09:15:02.123Z");
const ARRIVED = RECEIVED + 40_000;
const POOL = {} as Pool;
const ON = { LORE_UTOPIA_LAG_PROBE: "true" };

interface Run {
  delta?: Partial<OwedDelta>;
  env?: NodeJS.ProcessEnv;
  mayPush?: boolean | Error;
  held?: boolean | Error;
  mirror?: () => Promise<void>;
}

async function probedAfter({
  delta = {},
  env = ON,
  mayPush = true,
  held = false,
  mirror = async () => {},
}: Run) {
  const probed: ProbedPost[] = [];
  const steps: string[] = [];

  await mirrorThenProbe(
    POOL,
    {
      repo: "o/r",
      delta: { commit: "abc1234", report: {}, receivedAt: RECEIVED, ...delta },
      arrivedAt: ARRIVED,
    },
    async () => {
      steps.push("mirror");
      await mirror();
    },
    {
      env,
      probe: async (post) => {
        probed.push(post);
      },
      mayPush: async () => {
        steps.push("ledger");

        if (mayPush instanceof Error) {
          throw mayPush;
        }

        return mayPush;
      },
      tombstonesHeld: async () => {
        steps.push("owed before");

        return async () => {
          steps.push("owed after");

          if (held instanceof Error) {
            throw held;
          }

          return held;
        };
      },
    },
  ).catch(() => undefined);

  return { probed, steps };
}

describe("mirrorThenProbe", () => {
  it("asks the ledger before the mirror, then starts a lore-tests probe timed from when CI's post of the report's last part reached lore-api", async () => {
    expect(await probedAfter({ delta: { seq: 2, total: 2 } })).toEqual({
      probed: [{ repo: "o/r", trigger: "lore-tests", postedAt: RECEIVED }],
      steps: ["ledger", "owed before", "mirror", "owed after"],
    });
  });

  it("times a part kept before lore-api recorded its receipt from when it was kept", async () => {
    const { probed } = await probedAfter({ delta: { receivedAt: undefined } });

    expect(probed).toEqual([
      { repo: "o/r", trigger: "lore-tests", postedAt: ARRIVED },
    ]);
  });

  it("starts no probe for a last part the ledger holds back", async () => {
    expect(await probedAfter({ mayPush: false })).toMatchObject({
      probed: [],
      steps: ["ledger", "mirror"],
    });
  });

  it("starts no probe when a tombstone of the last part was kept as owed rather than landed", async () => {
    const { probed } = await probedAfter({ held: true });

    expect(probed).toEqual([]);
  });

  it("starts no probe when what the mirror left owed cannot be read", async () => {
    const { probed } = await probedAfter({ held: new Error("database gone") });

    expect(probed).toEqual([]);
  });

  it("starts no probe when the mirror throws", async () => {
    const { probed } = await probedAfter({
      mirror: async () => {
        throw new Error("utopia answered 503");
      },
    });

    expect(probed).toEqual([]);
  });

  it("starts no probe for a part before the last, or a part with no report", async () => {
    const before = await probedAfter({ delta: { seq: 1, total: 2 } });
    const noReport = await probedAfter({ delta: { report: undefined } });

    expect([before.probed, noReport.probed]).toEqual([[], []]);
  });

  it("asks no ledger and starts no probe while the switch is off", async () => {
    expect(await probedAfter({ env: {} })).toEqual({
      probed: [],
      steps: ["mirror"],
    });
  });

  it("still mirrors and starts no probe when the ledger cannot be read", async () => {
    expect(await probedAfter({ mayPush: new Error("database gone") })).toEqual({
      probed: [],
      steps: ["ledger", "mirror"],
    });
  });
});
