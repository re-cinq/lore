import { describe, expect, it } from "vitest";
import { deferredTrace } from "./trace-deferred.js";
import type { TracePort } from "./trace-port.js";

const listing = (specs: string[]): TracePort =>
  ({ listSpecs: async () => specs }) as unknown as TracePort;

describe("deferredTrace", () => {
  it("chooses no port until the first read, then reads re-cinq/lore's specs through the one port it chose, asking once", async () => {
    const asked: string[] = [];
    const trace = deferredTrace(async () => {
      asked.push("choose");

      return listing(["specs/a/spec.md"]);
    });
    const beforeRead = [...asked];

    const reads = await Promise.all([
      trace.listSpecs("re-cinq/lore"),
      trace.listSpecs("re-cinq/lore"),
    ]);

    expect({ beforeRead, reads, asked }).toEqual({
      beforeRead: [],
      reads: [["specs/a/spec.md"], ["specs/a/spec.md"]],
      asked: ["choose"],
    });
  });

  it("rejects a read when the port cannot be chosen", async () => {
    const trace = deferredTrace(async () => {
      throw new Error("no layer");
    });

    await expect(trace.listSpecs("re-cinq/lore")).rejects.toThrow("no layer");
  });
});
