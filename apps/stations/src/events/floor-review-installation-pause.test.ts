import { describe, expect, it } from "vitest";
import { floorReviewHandlers } from "./floor-review-handlers.js";

const REPO = "suspended-org/svc";

const GATED: ReadonlyArray<[string, Record<string, unknown>]> = [
  ["github.pull_request.opened", {}],
  ["github.pull_request.synchronize", {}],
  ["github.pull_request.reopened", {}],
  ["github.pull_request.ready_for_review", {}],
  [
    "github.issue_comment.created",
    {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "@lore review",
    },
  ],
  [
    "github.pull_request_review_comment.created",
    {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "@lore review",
    },
  ],
  ["github.pull_request_review.submitted", {}],
  ["github.check_suite.completed", { pr_numbers: [412] }],
];

function scene(installationActive: (repo: string) => Promise<boolean>) {
  const touched: string[] = [];
  const handlers = floorReviewHandlers({
    installationActive,
    autoReview: async (repo) => {
      touched.push(`autoReview:${repo}`);

      return true;
    },
    review: async (repo) => {
      touched.push(`review:${repo}`);
      throw new Error("review deps reached");
    },
  });
  const deliver = (eventName: string, params: Record<string, unknown>) =>
    handlers.get(eventName)!({ repo: REPO, pr_number: 412, ...params }).then(
      () => "settled",
      (error: Error) => error.message,
    );

  return { deliver, touched };
}

describe("floor-review handlers under a paused installation (FR-584)", () => {
  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "reaches the review on every gated event while the installation is active",
    async () => {
      const reached: string[] = [];

      for (const [eventName, params] of GATED) {
        const { deliver, touched } = scene(async () => true);

        await deliver(eventName, params);

        if (touched.length > 0) {
          reached.push(eventName);
        }
      }

      expect(reached).toEqual(GATED.map(([name]) => name));
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "starts nothing, and reads no settings, on any gated event while the organization is suspended or uninstalled",
    async () => {
      const outcomes: Record<string, { result: string; touched: string[] }> =
        {};

      for (const [eventName, params] of GATED) {
        const { deliver, touched } = scene(async () => false);

        outcomes[eventName] = {
          result: await deliver(eventName, params),
          touched,
        };
      }

      expect(outcomes).toEqual(
        Object.fromEntries(
          GATED.map(([name]) => [name, { result: "settled", touched: [] }]),
        ),
      );
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "refuses rather than lets the event through when the installation check errors",
    async () => {
      const outcomes: Record<string, { result: string; touched: string[] }> =
        {};

      for (const [eventName, params] of GATED) {
        const { deliver, touched } = scene(async () => {
          throw new Error("installations store unavailable");
        });

        outcomes[eventName] = {
          result: await deliver(eventName, params),
          touched,
        };
      }

      expect(outcomes).toEqual(
        Object.fromEntries(
          GATED.map(([name]) => [
            name,
            { result: "installations store unavailable", touched: [] },
          ]),
        ),
      );
    },
  );
});
