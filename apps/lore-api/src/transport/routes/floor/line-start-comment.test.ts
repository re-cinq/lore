import type { IssueCommentFacts } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { describe, expect, it } from "vitest";
import {
  commentAuthorOf,
  commentDaysFrom,
  commentLineRefusal,
  commentStartNotice,
} from "./line-start-comment.js";

const COMMENT: IssueCommentFacts = {
  issue: 7,
  authorId: 4242,
  authorLogin: "ada",
  authorIsBot: false,
  createdAt: "2026-12-10T09:00:00Z",
  edited: false,
  url: "https://github.com/acme/app/issues/7#issuecomment-901",
};

const COMMENT_LINK = {
  id: 901,
  url: "https://github.com/acme/app/issues/7#issuecomment-901",
};

const RULE = { maxAgeDays: 14, now: new Date("2026-12-18T12:00:00Z") };

const titleOf = (answer: number | { body: { title: string } }) =>
  typeof answer === "number" ? answer : answer.body.title;

describe("commentAuthorOf", () => {
  it("answers 4242, the author of an unedited comment on issue 7 written 8 days ago", () => {
    expect(commentAuthorOf(COMMENT, 7, RULE)).toBe(4242);
  });

  it("refuses comment_not_found for no comment and for a comment on issue 8", () => {
    expect([
      titleOf(commentAuthorOf(null, 7, RULE)),
      titleOf(commentAuthorOf(COMMENT, 8, RULE)),
    ]).toEqual(["comment_not_found", "comment_not_found"]);
  });

  it("refuses comment_edited for an edited comment", () => {
    expect(
      titleOf(commentAuthorOf({ ...COMMENT, edited: true }, 7, RULE)),
    ).toBe("comment_edited");
  });

  it("refuses comment_stale for a comment 15 days old, and takes one exactly 14 days old", () => {
    expect([
      titleOf(
        commentAuthorOf(
          { ...COMMENT, createdAt: "2026-12-03T12:00:00Z" },
          7,
          RULE,
        ),
      ),
      titleOf(
        commentAuthorOf(
          { ...COMMENT, createdAt: "2026-12-04T12:00:00Z" },
          7,
          RULE,
        ),
      ),
    ]).toEqual(["comment_stale", 4242]);
  });

  it("refuses starter_below_write for a bot's comment and for one whose author GitHub names no one", () => {
    expect([
      titleOf(commentAuthorOf({ ...COMMENT, authorIsBot: true }, 7, RULE)),
      titleOf(commentAuthorOf({ ...COMMENT, authorId: null }, 7, RULE)),
    ]).toEqual(["starter_below_write", "starter_below_write"]);
  });
});

describe("commentDaysFrom", () => {
  it("answers 30 for 30, and 14 when unset, 0, negative or not a whole number", () => {
    expect(
      ["30", undefined, "0", "-3", "2.5", "many"].map(commentDaysFrom),
    ).toEqual([30, 14, 14, 14, 14, 14]);
  });
});

describe("commentLineRefusal", () => {
  it("takes implementation-loop the pack supplies, refuses line_not_allowed for 00-request-intake it does not, and asks nothing of a start that names no comment", async () => {
    const packLines = async () => new Set(["implementation-loop"]);

    expect([
      await commentLineRefusal(packLines, "implementation-loop", COMMENT_LINK),
      (await commentLineRefusal(packLines, "00-request-intake", COMMENT_LINK))
        ?.body.title,
      await commentLineRefusal(packLines, "00-request-intake", null),
    ]).toEqual([null, "line_not_allowed", null]);
  });
});

describe("commentStartNotice", () => {
  it("names run-1, the line and the comment's link", () => {
    expect(
      commentStartNotice("run-1", "implementation-loop", COMMENT.url),
    ).toBe(
      "Lore started run `run-1` of line `implementation-loop` as the author of https://github.com/acme/app/issues/7#issuecomment-901.",
    );
  });
});
