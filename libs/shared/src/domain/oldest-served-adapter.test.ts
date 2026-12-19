import { describe, expect, it } from "vitest";
import {
  OLDEST_ADAPTER_HEADER,
  OLDEST_SERVED_ADAPTER,
  adapterTooOldLine,
  isBelowOldestServed,
} from "./oldest-served-adapter.js";

describe("isBelowOldestServed", () => {
  it("returns true when 2.3.0 meets an oldest of 2.4.0", () => {
    expect(isBelowOldestServed("2.3.0", "2.4.0")).toBe(true);
  });

  it("returns true when 2.9.0 meets an oldest of 2.10.0", () => {
    expect(isBelowOldestServed("2.9.0", "2.10.0")).toBe(true);
  });

  it("returns false when the version equals the oldest", () => {
    expect(isBelowOldestServed("2.4.0", "2.4.0")).toBe(false);
  });

  it("returns false when the version is above the oldest", () => {
    expect(isBelowOldestServed("3.0.0", "2.4.0")).toBe(false);
  });

  it("returns false for 0.0.0-dev, the build of a checkout", () => {
    expect(isBelowOldestServed("0.0.0-dev", "2.4.0")).toBe(false);
  });

  it("returns false when the version is dev, which no release carries", () => {
    expect(isBelowOldestServed("dev", "2.4.0")).toBe(false);
  });

  it("returns false when the version is empty", () => {
    expect(isBelowOldestServed("", "2.4.0")).toBe(false);
  });

  it("returns false when the oldest is empty, which names no release", () => {
    expect(isBelowOldestServed("2.3.0", "")).toBe(false);
  });

  it("returns false when the oldest is soon, which names no release", () => {
    expect(isBelowOldestServed("2.3.0", "soon")).toBe(false);
  });
});

describe("adapterTooOldLine", () => {
  it("names 2.3.0, the oldest 2.4.0 and the way to a newer adapter on one line", () => {
    expect(adapterTooOldLine("2.3.0", "2.4.0")).toBe(
      "Lore adapter 2.3.0 is older than 2.4.0, the oldest release this server serves: run `npx -y @re-cinq/lore-mcp@latest setup`, or `setup --local <checkout>` from a checkout of Lore.",
    );
  });
});

describe("the oldest served adapter", () => {
  it("is an X.Y.Z release, and the header that names it is X-Lore-Oldest-Adapter", () => {
    expect({
      oldest: OLDEST_SERVED_ADAPTER,
      header: OLDEST_ADAPTER_HEADER,
    }).toEqual({
      oldest: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      header: "X-Lore-Oldest-Adapter",
    });
  });
});
