import { describe, expect, it } from "vitest";
import { producedOf } from "./wait-produced.js";

const blobs = { put: async () => ({ hash: "blob-1" }) };
const round = { handoff: null, clearsBrief: false };

describe("producedOf", () => {
  it("records the ids of the body reviews the brief hands the fix, so a later wait counts them as read", async () => {
    const produced = await producedOf(
      { blobs },
      {
        outcome: "changes_requested",
        args: {
          reason: "review_changes_requested_by_people",
          people_threads: "[]",
          people_reviews: JSON.stringify([
            { reviewId: 900, author: "alice", body: "Split this." },
          ]),
        },
      },
      round,
    );

    expect(produced).toEqual({
      people_review_ids: "[900]",
      round_brief: "blob-1",
    });
  });

  it("records none for Lore's own findings, which carry no body review", async () => {
    const produced = await producedOf(
      { blobs },
      {
        outcome: "changes_requested",
        args: {
          reason: "review_changes_requested",
          review_feedback_sha: "abc",
          review_feedback: "- a.ts:1 wrong",
        },
      },
      round,
    );

    expect(produced).toEqual({ round_brief: "blob-1" });
  });
});
