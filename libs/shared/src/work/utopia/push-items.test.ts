import { describe, it, expect } from "vitest";
import { tombstone } from "../../domain/utopia/statements.js";
import type {
  DocumentPushOutcome,
  PushAction,
} from "../../outbound/utopia/utopia-client.js";
import { UtopiaError } from "../../outbound/utopia/utopia-client.js";
import {
  combineOutcomes,
  mirrorFailure,
  mirrorKeyedItems,
  pushDocuments,
  pushItems,
} from "./push-items.js";
import type {
  PushItem,
  StatementItem,
} from "../../domain/utopia/statements.js";

const answering = (actions: Record<string, PushAction>) => ({
  push: async ({ externalId }: { externalId: string }) => ({
    action: actions[externalId],
  }),
});

describe("pushItems", () => {
  it("counts doc:a created, doc:b updated and doc:c unchanged and names nothing under failed", async () => {
    const outcome = await pushItems(
      answering({
        "doc:a": "created",
        "doc:b": "updated",
        "doc:c": "unchanged",
      }),
      [tombstone("doc:a"), tombstone("doc:b"), tombstone("doc:c")],
    );

    expect(outcome).toEqual({
      items: 3,
      created: 1,
      updated: 1,
      unchanged: 1,
      failed: [],
    });
  });

  it("names test:a.ts under failed and counts no NaN when Utopia answers duplicate", async () => {
    const outcome = await pushItems(
      answering({ "test:a.ts": "duplicate", "test:b.ts": "created" }),
      [tombstone("test:a.ts"), tombstone("test:b.ts")],
    );

    expect(outcome).toEqual({
      items: 2,
      created: 1,
      updated: 0,
      unchanged: 0,
      failed: [
        "test:a.ts: duplicate, another document in the knowledge base holds the same content",
      ],
    });
  });

  it("counts nothing for a tombstone Utopia marked missing", async () => {
    const outcome = await pushItems(answering({ "doc:a": "marked_missing" }), [
      tombstone("doc:a"),
    ]);

    expect(outcome).toEqual({
      items: 1,
      created: 0,
      updated: 0,
      unchanged: 0,
      failed: [],
    });
  });
});

describe("mirrorFailure", () => {
  it("names the first of two failed items and the item count", () => {
    expect(
      mirrorFailure({
        items: 5,
        created: 3,
        updated: 0,
        unchanged: 0,
        failed: ["a: boom", "b: bang"],
      }),
    ).toEqual("2 of 5 items failed: a: boom");
  });
});

describe("pushDocuments", () => {
  it("counts doc:a created, doc:b moved as updated and doc:c unchanged and names doc:d under failed when Utopia answers duplicate", async () => {
    const answers: Record<string, DocumentPushOutcome["action"]> = {
      "doc:a": "created",
      "doc:b": "moved",
      "doc:c": "unchanged",
      "doc:d": "duplicate",
      "doc:e": "marked_missing",
    };
    const outcome = await pushDocuments(
      { push: async ({ external_id }) => ({ action: answers[external_id] }) },
      Object.keys(answers).map((external_id) => ({
        external_id,
        filename: external_id,
      })),
    );

    expect(outcome).toEqual({
      items: 5,
      created: 1,
      updated: 1,
      unchanged: 1,
      failed: [
        "doc:d: duplicate, another document in the knowledge base holds the same content",
      ],
    });
  });
});

describe("combineOutcomes", () => {
  it("adds 2 + 1 items and keeps the failed of both in order", () => {
    expect(
      combineOutcomes(
        { items: 2, created: 1, updated: 0, unchanged: 0, failed: ["a: x"] },
        { items: 1, created: 0, updated: 1, unchanged: 0, failed: ["b: y"] },
      ),
    ).toEqual({
      items: 3,
      created: 1,
      updated: 1,
      unchanged: 0,
      failed: ["a: x", "b: y"],
    });
  });
});

const bareItem = (externalId: string): StatementItem => ({
  externalId,
  e: [],
  s: [],
});

function keyedMirror(answers: Record<string, (PushAction | Error)[]>) {
  const pushes: string[] = [];
  const recorded = new Map<string, string[]>();

  return {
    pushes,
    recorded,
    deps: {
      push: async ({ externalId }: PushItem) => {
        pushes.push(externalId);
        const answer = answers[externalId]?.shift() ?? "created";

        if (answer instanceof Error) {
          throw answer;
        }

        return { action: answer };
      },
      ledger: {
        pushedFor: async () => [],
        record: async (key: string, externalIds: string[]) => {
          recorded.set(key, externalIds);
        },
      },
      sweepMissing: async () => undefined,
    },
  };
}

const ITEMS = ["test:a.ts#1", "test:a.ts#2", "test:a.ts#3"].map(bareItem);

describe("mirrorKeyedItems", () => {
  it("pushes test:a.ts#2 again after its push timed out, the two that landed once, and records the three ids", async () => {
    const timeout = new DOMException("aborted due to timeout", "TimeoutError");
    const mirror = keyedMirror({ "test:a.ts#2": [timeout, "updated"] });
    const { outcome } = await mirrorKeyedItems(mirror.deps, "test:a.ts", ITEMS);

    expect({
      outcome,
      pushes: mirror.pushes,
      recorded: mirror.recorded.get("test:a.ts"),
    }).toEqual({
      outcome: { items: 3, created: 2, updated: 1, unchanged: 0, failed: [] },
      pushes: ["test:a.ts#1", "test:a.ts#2", "test:a.ts#3", "test:a.ts#2"],
      recorded: ["test:a.ts#1", "test:a.ts#2", "test:a.ts#3"],
    });
  });

  it("names test:a.ts#2 under failed after its second push answered 503 too, and records no id", async () => {
    const busy = () => new UtopiaError(503, "busy");
    const mirror = keyedMirror({ "test:a.ts#2": [busy(), busy(), "created"] });
    const { outcome } = await mirrorKeyedItems(mirror.deps, "test:a.ts", ITEMS);

    expect({
      failed: outcome.failed,
      pushes: mirror.pushes.filter((id) => id === "test:a.ts#2").length,
      recorded: mirror.recorded.get("test:a.ts"),
    }).toEqual({
      failed: ["test:a.ts#2: utopia answered 503: busy"],
      pushes: 2,
      recorded: undefined,
    });
  });

  it("pushes test:a.ts#1 and test:a.ts#3 again one at a time after both timed out", async () => {
    const timeout = () =>
      new DOMException("aborted due to timeout", "TimeoutError");
    const tried = new Set<string>();
    const state = { inFlight: 0, widestRetry: 0 };
    const push = async ({ externalId }: PushItem) => {
      const retry = tried.has(externalId);

      tried.add(externalId);
      state.inFlight += 1;
      state.widestRetry = retry
        ? Math.max(state.widestRetry, state.inFlight)
        : state.widestRetry;
      await new Promise((resolve) => setTimeout(resolve, 5));
      state.inFlight -= 1;

      if (!retry && externalId !== "test:a.ts#2") {
        throw timeout();
      }

      return { action: "created" as const };
    };
    const { outcome } = await mirrorKeyedItems(
      { ...keyedMirror({}).deps, push },
      "test:a.ts",
      ITEMS,
    );

    expect({ failed: outcome.failed, widestRetry: state.widestRetry }).toEqual({
      failed: [],
      widestRetry: 1,
    });
  });

  it("names test:a.ts#3 under failed without pushing it again once test:a.ts#1 failed its second push", async () => {
    const timeout = () =>
      new DOMException("aborted due to timeout", "TimeoutError");
    const mirror = keyedMirror({
      "test:a.ts#1": [timeout(), timeout()],
      "test:a.ts#3": [timeout(), "created"],
    });
    const { outcome } = await mirrorKeyedItems(mirror.deps, "test:a.ts", ITEMS);

    expect({ failed: outcome.failed, pushes: mirror.pushes }).toEqual({
      failed: [
        "test:a.ts#1: aborted due to timeout",
        "test:a.ts#3: not pushed again, the push before it failed twice",
      ],
      pushes: ["test:a.ts#1", "test:a.ts#2", "test:a.ts#3", "test:a.ts#1"],
    });
  });

  it("pushes test:a.ts#1, which Utopia refused with a 422, and test:a.ts#3, which it answered duplicate, once each", async () => {
    const mirror = keyedMirror({
      "test:a.ts#1": [new UtopiaError(422, "bad entity")],
      "test:a.ts#3": ["duplicate"],
    });
    const { outcome } = await mirrorKeyedItems(mirror.deps, "test:a.ts", ITEMS);

    expect({ failed: outcome.failed.length, pushes: mirror.pushes }).toEqual({
      failed: 2,
      pushes: ["test:a.ts#1", "test:a.ts#2", "test:a.ts#3"],
    });
  });
});
