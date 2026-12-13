import { afterEach, describe, expect, it } from "vitest";
import { headReadyOfPull, useHeadReadyReader } from "./loop-head-ready.js";

describe("headReadyOfPull", () => {
  afterEach(() => useHeadReadyReader(null));

  it("answers false for acme/widgets#12 while no reader is wired", async () => {
    expect(await headReadyOfPull("acme/widgets", 12)).toBe(false);
  });

  it("answers the wired reader's true for acme/widgets#12, asked with that repository and number", async () => {
    const asked: string[] = [];

    useHeadReadyReader(async (repo, prNumber) => {
      asked.push(`${repo}#${prNumber}`);

      return true;
    });

    expect({
      ready: await headReadyOfPull("acme/widgets", 12),
      asked,
    }).toEqual({ ready: true, asked: ["acme/widgets#12"] });
  });
});
