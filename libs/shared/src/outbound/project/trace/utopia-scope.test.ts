import { describe, it, expect } from "vitest";
import { scopeOf } from "./utopia-scope.js";
import { inOneTraceCall } from "./trace-call.js";
import type { Gate } from "../../../lib/concurrency/gate.js";

const noGraph = {
  entitiesByName: async () => [],
  entitiesContaining: async () => [],
  entityDetail: async () => null,
};

describe("scopeOf", () => {
  it("has at most 8 of 20 batch reads in flight, each holding one slot, and keeps a reader without the batch read without one", async () => {
    const flight = { now: 0, most: 0 };
    const batched = scopeOf({
      reads: {
        documentByExternalId: async () => null,
        documentsByExternalIds: async <T>() => {
          flight.now += 1;
          flight.most = Math.max(flight.most, flight.now);
          await new Promise((resolve) => setImmediate(resolve));
          flight.now -= 1;

          return new Map<string, T>();
        },
      },
      graph: noGraph,
    });
    const single = scopeOf({
      reads: { documentByExternalId: async () => null },
      graph: noGraph,
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        batched.reads.documentsByExternalIds?.(
          "kb-1",
          "src-cov",
          [`code:src/${n}.ts`],
          (content) => content,
        ),
      ),
    );
    expect({
      most: flight.most,
      single: single.reads.documentsByExternalIds,
    }).toEqual({ most: 8, single: undefined });
  });

  it("has at most 8 requests of 20 batch reads of 3 requests each in flight when the reads send each request through the gate", async () => {
    const flight = { now: 0, most: 0 };
    const request = async () => {
      flight.now += 1;
      flight.most = Math.max(flight.most, flight.now);
      await new Promise((resolve) => setImmediate(resolve));
      flight.now -= 1;
    };
    const { reads } = scopeOf({
      reads: {
        documentByExternalId: async () => null,
        documentsByExternalIdsThrough:
          (gate: Gate) =>
          async <T>() => {
            await Promise.all([gate(request), gate(request), gate(request)]);

            return new Map<string, T>();
          },
      },
      graph: noGraph,
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        reads.documentsByExternalIds?.(
          "kb-1",
          "src-cov",
          [`code:src/${n}.ts`],
          (content) => content,
        ),
      ),
    );
    expect(flight.most).toBe(8);
  });

  it("has at most 8 of 20 single reads in flight each through its own scope of one trace call, as without the batch route", async () => {
    const flight = { now: 0, most: 0 };
    const reads = {
      documentByExternalId: async () => {
        flight.now += 1;
        flight.most = Math.max(flight.most, flight.now);
        await new Promise((resolve) => setImmediate(resolve));
        flight.now -= 1;

        return null;
      },
    };

    await inOneTraceCall(() =>
      Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          scopeOf({ reads, graph: noGraph }).reads.documentByExternalId(
            "kb-1",
            "src-cov",
            `code:src/${n}.ts`,
          ),
        ),
      ),
    );
    expect(flight.most).toBe(8);
  });

  it("has at most 8 of 20 neighbours reads in flight, each holding one slot, and keeps a graph without the neighbours read without one", async () => {
    const flight = { now: 0, most: 0 };
    const lean = scopeOf({
      reads: { documentByExternalId: async () => null },
      graph: {
        ...noGraph,
        neighbours: async () => {
          flight.now += 1;
          flight.most = Math.max(flight.most, flight.now);
          await new Promise((resolve) => setImmediate(resolve));
          flight.now -= 1;

          return new Map();
        },
      },
    });
    const plain = scopeOf({
      reads: { documentByExternalId: async () => null },
      graph: noGraph,
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        lean.graph.neighbours?.("kb-1", [`file-${n}`], "covers", "in"),
      ),
    );
    expect({ most: flight.most, plain: plain.graph.neighbours }).toEqual({
      most: 8,
      plain: undefined,
    });
  });
});
