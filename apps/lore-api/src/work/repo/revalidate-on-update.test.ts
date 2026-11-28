import { describe, it, expect } from "vitest";
import type { IngestStart, StoredValidation } from "@re-cinq/lore-shared";
import { revalidateOnUpdate } from "./revalidate-on-update.js";

describe("revalidateOnUpdate", () => {
  it("re-runs the checks for acme/app, already onboarded, with the ingest it just started, and saves them", async () => {
    const ingest: IngestStart = {
      started: ["lore-ingest.yml", "lore-tests.yml"],
      gaps: [],
    };
    const stored: StoredValidation = {
      at: "2026-11-28T10:00:00.000Z",
      webhook: { status: "passed", detail: "Webhook is set" },
      roundTrip: { status: "passed", detail: "GitHub's ping reached Lore" },
      ingest,
    };
    const saved: [string, StoredValidation][] = [];

    const result = await revalidateOnUpdate(
      {
        onboarded: async () => true,
        startIngest: () => Promise.resolve(ingest),
        validate: (_repo, started) =>
          Promise.resolve({ ...stored, ingest: started }),
        log: () => undefined,
        save: (repo, validation) => {
          saved.push([repo, validation]);

          return Promise.resolve();
        },
      },
      "acme/app",
    );

    expect({ result, saved }).toEqual({
      result: stored,
      saved: [["acme/app", stored]],
    });
  });

  it("returns null and calls nothing else when acme/app is not onboarded", async () => {
    const calls: string[] = [];

    const result = await revalidateOnUpdate(
      {
        onboarded: async () => false,
        startIngest: () => {
          calls.push("startIngest");

          return Promise.reject(new Error("must not start"));
        },
        validate: () => {
          calls.push("validate");

          return Promise.reject(new Error("must not validate"));
        },
        save: () => {
          calls.push("save");

          return Promise.resolve();
        },
        log: (line) => calls.push(line),
      },
      "acme/app",
    );

    expect({ result, calls }).toEqual({ result: null, calls: [] });
  });

  it("logs a failing startIngest for acme/app, saves nothing and returns null", async () => {
    const saved: string[] = [];
    const logged: string[] = [];

    const result = await revalidateOnUpdate(
      {
        onboarded: async () => true,
        startIngest: () => Promise.reject(new Error("workflows disabled")),
        validate: () => Promise.reject(new Error("must not validate")),
        save: (repo) => {
          saved.push(repo);

          return Promise.resolve();
        },
        log: (line) => logged.push(line),
      },
      "acme/app",
    );

    expect({ result, saved, logged }).toEqual({
      result: null,
      saved: [],
      logged: ["[onboarding-check] acme/app: workflows disabled"],
    });
  });
});
