import { afterEach, describe, expect, it, vi } from "vitest";
import { docPushOrder, docSetHeldBack } from "./doc-push-order.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the order key of a document push", () => {
  it("takes the next key of the shared sequence when Postgres answers", async () => {
    const pool = { query: vi.fn(async () => ({ rows: [{ drawn: "42" }] })) };

    expect(await docPushOrder(pool as never, "re-cinq/lore")).toBe(
      "seq:0000000000000000042",
    );
  });

  it("takes no key and logs the repository and the Postgres error under the utopia-push-order prefix when the sequence cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = {
      query: vi.fn(async () => {
        throw new Error("permission denied for sequence utopia_doc_push_order");
      }),
    };

    const key = await docPushOrder(pool as never, "re-cinq/lore");

    expect({ key, logged: warn.mock.calls }).toEqual({
      key: undefined,
      logged: [
        [
          "[utopia-push-order] re-cinq/lore: lore.utopia_doc_push_order unreadable, push not ordered: permission denied for sequence utopia_doc_push_order",
        ],
      ],
    });
  });

  it("logs the repository, the document and both keys under the utopia-doc-order prefix when a document's set write is held back", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    docSetHeldBack("re-cinq/lore")(
      "specs/runs/spec.md",
      "seq:0000000000000000001",
      "seq:0000000000000000002",
    );

    expect(warn.mock.calls).toEqual([
      [
        "[utopia-doc-order] re-cinq/lore specs/runs/spec.md: set not written, a push that drew a later number wrote it (held seq:0000000000000000001, recorded seq:0000000000000000002)",
      ],
    ]);
  });
});
