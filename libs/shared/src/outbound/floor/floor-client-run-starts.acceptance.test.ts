import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { floorClient, useMirrorOwner } from "./floor-client.js";
import { gitItem, valueItem } from "./floor-items.js";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

describe("floorClient run start provenance guard (FR-215)", () => {
  beforeEach(() => {
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    useMirrorOwner(null);
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("refuses a run start that omits started_by or uses an unrecognised shape before calling the floor", async () => {
    const floorCalls: string[] = [];

    globalThis.fetch = async (input) => {
      floorCalls.push(String(input instanceof Request ? input.url : input));

      return new Response(
        JSON.stringify({
          run: {
            id: "run-unexpected",
            lineId: "code-review",
            lineHash: "h1",
            repo: "github.com/acme/app",
            subjectKey: null,
            startItems: {},
            outcome: null,
            reason: null,
            createdAt: "2026-11-25T10:00:00.000Z",
            finishedAt: null,
          },
          joined: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const missing = await settledOutcome(
      floorClient().lines.start("code-review", {
        repo: "github.com/acme/app",
        startItems: { repo: gitItem("acme/app", "main") },
      }),
    );
    const malformed = await settledOutcome(
      floorClient().lines.start("code-review", {
        repo: "github.com/acme/app",
        startItems: {
          repo: gitItem("acme/app", "main"),
          started_by: valueItem("unknown:123"),
        },
      }),
    );

    expect({ missing, malformed, floorCalls }).toEqual({
      missing: "rejected",
      malformed: "rejected",
      floorCalls: [],
    });
  });
});

async function settledOutcome(
  promise: Promise<unknown>,
): Promise<"resolved" | "rejected"> {
  try {
    await promise;

    return "resolved";
  } catch {
    return "rejected";
  }
}
