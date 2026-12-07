import { describe, expect, it, vi } from "vitest";
import { projectLayerOf, readProjectLayer } from "./project-layer.js";
import type { PgPool } from "../../memory-store.js";

function poolAnswering(layer: unknown, asked: unknown[][] = []): PgPool {
  return {
    query: async (_sql: string, params?: unknown[]) => {
      asked.push(params ?? []);

      return { rows: layer === undefined ? [] : [{ layer }] };
    },
  } as unknown as PgPool;
}

describe("projectLayerOf", () => {
  it("answers the layer re-cinq/lore's settings name in knowledge_layer, asking for that repository", async () => {
    const asked: unknown[][] = [];

    expect(
      await projectLayerOf(poolAnswering("utopia", asked), "re-cinq/lore"),
    ).toBe("utopia");
    expect(asked).toEqual([["re-cinq/lore"]]);
  });

  it("answers no layer for a repository that names none, names both, or is not known", async () => {
    expect([
      await projectLayerOf(poolAnswering(null), "re-cinq/lore"),
      await projectLayerOf(poolAnswering("both"), "re-cinq/lore"),
      await projectLayerOf(poolAnswering(undefined), "re-cinq/other"),
    ]).toEqual([undefined, undefined, undefined]);
  });

  it("answers no layer when the settings cannot be read, so the install's choice stands, and warns naming re-cinq/lore", async () => {
    const failing = {
      query: async () => {
        throw new Error("connection refused");
      },
    } as unknown as PgPool;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const layer = await projectLayerOf(failing, "re-cinq/lore");

    expect({ layer, warned: warn.mock.calls.map(([line]) => line) }).toEqual({
      layer: undefined,
      warned: [
        "[knowledge] re-cinq/lore: settings unreadable, the install's layer answers: connection refused",
      ],
    });
    warn.mockRestore();
  });
});

describe("readProjectLayer", () => {
  it("throws when the settings of re-cinq/lore cannot be read, so the caller does not answer from another store", async () => {
    const failing = {
      query: async () => {
        throw new Error("connection refused");
      },
    } as unknown as PgPool;

    await expect(readProjectLayer(failing, "re-cinq/lore")).rejects.toThrow(
      "connection refused",
    );
  });
});
