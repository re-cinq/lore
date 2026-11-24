import { describe, it, expect } from "vitest";
import {
  memoryStore,
  setMemoryStore,
  selectMemoryStore,
  type MemoryStore,
} from "./memory-store.js";

describe("memoryStore", () => {
  it("throws when no store has been set", () => {
    expect(() => memoryStore()).toThrow();
  });

  it("returns the store registered via setMemoryStore", () => {
    const registered = { backend: "postgres" } as unknown as MemoryStore;

    setMemoryStore(registered);
    expect(memoryStore()).toBe(registered);
  });
});

describe("selectMemoryStore", () => {
  it("returns a postgres store for the given pgPool", () => {
    const store = selectMemoryStore({ pgPool: {} });

    expect(store.backend).toBe("postgres");
  });

  it("throws when no pgPool is given", () => {
    expect(() => selectMemoryStore({})).toThrow(/pgPool/);
  });
});
