import { describe, expect, it } from "vitest";
import { meteredTrace } from "./trace-metered.js";
import type { TracePort } from "./trace-port.js";

const portOf = (reads: Partial<TracePort>) => reads as TracePort;

describe("meteredTrace", () => {
  it("answers the port's spec list and counts listSpecs as ok", async () => {
    const counted: string[] = [];
    const trace = meteredTrace(
      portOf({ listSpecs: async () => ["specs/a/spec.md"] }),
      (read, outcome) => counted.push(`${read} ${outcome}`),
    );

    expect(await trace.listSpecs("o/r")).toEqual(["specs/a/spec.md"]);
    expect(counted).toEqual(["listSpecs ok"]);
  });

  it("rejects with the port's own failure and counts testsCovering as error", async () => {
    const counted: string[] = [];
    const trace = meteredTrace(
      portOf({
        testsCovering: async () =>
          Promise.reject(new Error("utopia answered 503")),
      }),
      (read, outcome) => counted.push(`${read} ${outcome}`),
    );

    await expect(
      trace.testsCovering("o/r", { file: "src/a.ts" }),
    ).rejects.toThrow("utopia answered 503");
    expect(counted).toEqual(["testsCovering error"]);
  });

  it("hands every argument of callers through to the port", async () => {
    const asked: unknown[][] = [];
    const trace = meteredTrace(
      portOf({
        callers: async (...args) => {
          asked.push(args);

          return [];
        },
      }),
      () => undefined,
    );

    await trace.callers("o/r", "run", "callees");
    expect(asked).toEqual([["o/r", "run", "callees"]]);
  });
});
