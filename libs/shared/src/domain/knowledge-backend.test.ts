import { describe, it, expect } from "vitest";
import {
  installBackend,
  installLayer,
  projectBackend,
  resolveBackend,
  searchBackend,
} from "./knowledge-backend.js";

const WITH_UTOPIA = {
  UTOPIA_API_URL: "https://utopia.example",
  UTOPIA_TOKEN: "utp_pat_x",
};

describe("resolveBackend", () => {
  it("returns utopia when the request names utopia over a repo set to both", () => {
    expect(resolveBackend("utopia", "both", {})).toBe("utopia");
  });

  it("returns both when the request names none and the repo is set to both", () => {
    expect(resolveBackend(undefined, "both", {})).toBe("both");
  });

  it("returns utopia when neither the request nor the repo names a backend on an install with a Utopia reader", () => {
    expect(resolveBackend(undefined, undefined, WITH_UTOPIA)).toBe("utopia");
  });

  it("returns lore when neither the request nor the repo names a backend on an install without Utopia", () => {
    expect(resolveBackend(undefined, undefined, {})).toBe("lore");
  });

  it("keeps a utopia the repo or the request names on an install without Utopia: only the unset default follows the install", () => {
    expect([
      resolveBackend(undefined, "utopia", {}),
      resolveBackend("utopia", undefined, {}),
      resolveBackend("both", "lore", {}),
    ]).toEqual(["utopia", "utopia", "both"]);
  });
});

describe("installBackend", () => {
  it("is utopia only where the install has both the Utopia URL and its token", () => {
    expect([
      installBackend(WITH_UTOPIA),
      installBackend({ UTOPIA_API_URL: "https://utopia.example" }),
      installBackend({ UTOPIA_TOKEN: "utp_pat_x" }),
      installBackend({ UTOPIA_API_URL: "", UTOPIA_TOKEN: "" }),
      installBackend({}),
    ]).toEqual(["utopia", "lore", "lore", "lore", "lore"]);
  });
});

describe("installLayer", () => {
  it("answers no layer when LORE_KNOWLEDGE_LAYER is unset or empty, and lore or utopia as named", () => {
    expect([
      installLayer({}),
      installLayer({ LORE_KNOWLEDGE_LAYER: "" }),
      installLayer({ LORE_KNOWLEDGE_LAYER: "lore" }),
      installLayer({ LORE_KNOWLEDGE_LAYER: "utopia" }),
    ]).toEqual([undefined, undefined, "lore", "utopia"]);
  });

  it("throws naming LORE_KNOWLEDGE_LAYER for both, which is no layer", () => {
    expect(() => installLayer({ LORE_KNOWLEDGE_LAYER: "both" })).toThrow(
      "LORE_KNOWLEDGE_LAYER must be lore or utopia, not both",
    );
  });

  it("makes lore the install's default over a Utopia reader when LORE_KNOWLEDGE_LAYER names lore, and utopia without one when it names utopia", () => {
    expect([
      installBackend({ ...WITH_UTOPIA, LORE_KNOWLEDGE_LAYER: "lore" }),
      installBackend({ LORE_KNOWLEDGE_LAYER: "utopia" }),
    ]).toEqual(["lore", "utopia"]);
  });
});

describe("projectBackend", () => {
  it("answers the project's knowledge_layer over its context_backend, the context_backend where it names no layer, and nothing where it names neither", () => {
    expect([
      projectBackend({ knowledgeLayer: "lore", contextBackend: "utopia" }, {}),
      projectBackend({ contextBackend: "both" }, {}),
      projectBackend({}, {}),
    ]).toEqual(["lore", "both", undefined]);
  });

  it("answers the install's LORE_KNOWLEDGE_LAYER over the project's older context_backend, and the project's knowledge_layer over both", () => {
    const env = { LORE_KNOWLEDGE_LAYER: "utopia" };

    expect([
      projectBackend({ contextBackend: "lore" }, env),
      projectBackend({ contextBackend: "both" }, env),
      projectBackend({ knowledgeLayer: "lore", contextBackend: "both" }, env),
    ]).toEqual(["utopia", "utopia", "lore"]);
  });

  it("lets the request's backend win over the project's knowledge_layer", () => {
    expect(
      resolveBackend("both", projectBackend({ knowledgeLayer: "utopia" }), {}),
    ).toBe("both");
  });
});

describe("searchBackend", () => {
  const searchLore = async () => ["lore hit"];

  it("returns Lore's hits and no notes for backend lore", async () => {
    expect(await searchBackend("lore", "search_memory", searchLore)).toEqual({
      results: ["lore hit"],
      notes: [],
    });
  });

  it("returns no hits and a no-reader note for backend utopia, never reading Lore", async () => {
    const neverRead = async (): Promise<string[]> => {
      throw new Error("Lore was read");
    };

    expect(await searchBackend("utopia", "search_memory", neverRead)).toEqual({
      results: [],
      notes: ["search_memory: no Utopia reader yet"],
    });
  });

  it("returns Lore's hits plus the no-reader note for backend both", async () => {
    expect(await searchBackend("both", "search_context", searchLore)).toEqual({
      results: ["lore hit"],
      notes: ["search_context: no Utopia reader yet"],
    });
  });

  const searchUtopia = async () => ["utopia hit"];

  it("returns Utopia's hits and no notes for backend utopia with a Utopia arm", async () => {
    const neverRead = async (): Promise<string[]> => {
      throw new Error("Lore was read");
    };

    expect(
      await searchBackend("utopia", "search_memory", neverRead, searchUtopia),
    ).toEqual({
      results: ["utopia hit"],
      notes: [],
    });
  });

  it("returns Lore's hits then Utopia's and no notes for backend both with a Utopia arm", async () => {
    expect(
      await searchBackend("both", "search_memory", searchLore, searchUtopia),
    ).toEqual({
      results: ["lore hit", "utopia hit"],
      notes: [],
    });
  });

  it("returns Lore's hits only and never reads the Utopia arm for backend lore", async () => {
    const neverRead = async (): Promise<string[]> => {
      throw new Error("Utopia was read");
    };

    expect(
      await searchBackend("lore", "search_memory", searchLore, neverRead),
    ).toEqual({
      results: ["lore hit"],
      notes: [],
    });
  });
});
