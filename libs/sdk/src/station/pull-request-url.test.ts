import { describe, expect, it } from "vitest";
import { parsePullRequestUrl } from "./pull-request-url.js";

describe("parsePullRequestUrl on github.com", () => {
  it("reads re-cinq/lore and 412 from https://github.com/re-cinq/lore/pull/412", () => {
    expect(
      parsePullRequestUrl("https://github.com/re-cinq/lore/pull/412"),
    ).toEqual({ repo: "re-cinq/lore", prNumber: 412 });
  });

  it("reads number 7 from a pull request url ending with a slash", () => {
    expect(parsePullRequestUrl("https://github.com/a/b/pull/7/")).toEqual({
      repo: "a/b",
      prNumber: 7,
    });
  });

  it("refuses the issue url https://github.com/re-cinq/lore/issues/412", () => {
    expect(() =>
      parsePullRequestUrl("https://github.com/re-cinq/lore/issues/412"),
    ).toThrow(
      new Error(
        "not a GitHub pull request url: https://github.com/re-cinq/lore/issues/412",
      ),
    );
  });
});

describe("parsePullRequestUrl on host ghe.example.com", () => {
  it("parses https://ghe.example.com/re-cinq/lore/pull/7 to re-cinq/lore #7", () => {
    expect(
      parsePullRequestUrl(
        "https://ghe.example.com/re-cinq/lore/pull/7",
        "ghe.example.com",
      ),
    ).toEqual({ repo: "re-cinq/lore", prNumber: 7 });
  });

  it("refuses a github.com pull request url when the host is ghe.example.com", () => {
    expect(() =>
      parsePullRequestUrl(
        "https://github.com/re-cinq/lore/pull/7",
        "ghe.example.com",
      ),
    ).toThrow(
      new Error(
        "not a GitHub pull request url: https://github.com/re-cinq/lore/pull/7",
      ),
    );
  });
});
