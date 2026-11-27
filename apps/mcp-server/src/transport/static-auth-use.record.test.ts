import { recordStaticAuthUseMetric } from "@re-cinq/lore-shared/otel/metrics.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordStaticAuthUse, runNamedBy } from "./static-auth-use.js";

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordStaticAuthUseMetric: vi.fn(),
}));

const RUN = "3f2b8c1e-5a4d-4c6b-9e7f-0a1b2c3d4e5f";

describe("runNamedBy refuses a value that only contains a UUID", () => {
  it("answers none for a UUID with text before or after it", () => {
    expect([
      runNamedBy({ "x-lore-run-id": `${RUN}-extra` }),
      runNamedBy({ "x-lore-run-id": `run=${RUN}` }),
      runNamedBy({ "x-lore-run-id": `${RUN} injected` }),
      runNamedBy({ "x-lore-run-id": "" }),
    ]).toEqual(["none", "none", "none", "none"]);
  });
});

describe("recordStaticAuthUse when the counter throws", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not throw and still writes the log line", () => {
    vi.mocked(recordStaticAuthUseMetric).mockImplementation(() => {
      throw new Error("meter unavailable");
    });
    const lines: string[] = [];

    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.join(" "));
    });

    expect(() => recordStaticAuthUse(RUN)).not.toThrow();
    expect(lines).toEqual([`[lore] static lore-mcp-auth use run=${RUN}`]);
  });
});
