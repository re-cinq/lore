import { describe, expect, it } from "vitest";
import {
  reviewerIsTrusted,
  type ReviewerTrustDeps,
} from "./reviewer-is-trusted.js";

const REPO = "acme/app";

function deps(permissions: Record<string, string>): {
  deps: ReviewerTrustDeps;
  asked: string[];
} {
  const asked: string[] = [];

  return {
    asked,
    deps: {
      permissionOf: async (repo, login) => {
        asked.push(`${repo}:${login}`);

        return permissions[login] ?? "none";
      },
    },
  };
}

describe("whether a reviewer may start work on a pull request", () => {
  it("trusts a CONTRIBUTOR or NONE reviewer whose permission on the repository is write, maintain or admin", async () => {
    const { deps: levels } = deps({
      writer: "write",
      maintainer: "maintain",
      owner: "admin",
    });

    expect(
      await Promise.all([
        reviewerIsTrusted(levels, REPO, {
          login: "writer",
          association: "CONTRIBUTOR",
        }),
        reviewerIsTrusted(levels, REPO, {
          login: "maintainer",
          association: "NONE",
        }),
        reviewerIsTrusted(levels, REPO, {
          login: "owner",
          association: "CONTRIBUTOR",
        }),
      ]),
    ).toEqual([true, true, true]);
  });

  it("does not trust a CONTRIBUTOR or NONE reviewer whose permission is read, triage or none", async () => {
    const { deps: levels } = deps({ reader: "read", triager: "triage" });

    expect(
      await Promise.all([
        reviewerIsTrusted(levels, REPO, {
          login: "reader",
          association: "CONTRIBUTOR",
        }),
        reviewerIsTrusted(levels, REPO, {
          login: "triager",
          association: "NONE",
        }),
        reviewerIsTrusted(levels, REPO, {
          login: "stranger",
          association: "NONE",
        }),
      ]),
    ).toEqual([false, false, false]);
  });

  it("does not trust a CONTRIBUTOR whose permission lookup fails", async () => {
    const failing: ReviewerTrustDeps = {
      permissionOf: () => Promise.reject(new Error("GitHub answered 502")),
    };

    expect(
      await reviewerIsTrusted(failing, REPO, {
        login: "writer",
        association: "CONTRIBUTOR",
      }),
    ).toBe(false);
  });

  it("trusts a MEMBER without asking GitHub for a permission", async () => {
    const { deps: levels, asked } = deps({});

    expect([
      await reviewerIsTrusted(levels, REPO, {
        login: "gedaiu",
        association: "MEMBER",
      }),
      asked,
    ]).toEqual([true, []]);
  });

  it("does not trust a bot, a reviewer with no login or one with no association, and asks GitHub about none of them", async () => {
    const { deps: levels, asked } = deps({
      "other-app[bot]": "write",
      writer: "write",
    });

    expect([
      await reviewerIsTrusted(levels, REPO, {
        login: "other-app[bot]",
        association: "NONE",
      }),
      await reviewerIsTrusted(levels, REPO, {
        login: "",
        association: "CONTRIBUTOR",
      }),
      await reviewerIsTrusted(levels, REPO, {
        login: "writer",
        association: "",
      }),
      asked,
    ]).toEqual([false, false, false, []]);
  });

  it("does not trust a bot or a reviewer with no login whatever association GitHub reports", async () => {
    const { deps: levels, asked } = deps({ "other-app[bot]": "admin" });

    expect([
      await reviewerIsTrusted(levels, REPO, {
        login: "other-app[bot]",
        association: "MEMBER",
      }),
      await reviewerIsTrusted(levels, REPO, {
        login: "",
        association: "OWNER",
      }),
      asked,
    ]).toEqual([false, false, []]);
  });

  it("does not trust a FIRST_TIME_CONTRIBUTOR, a FIRST_TIMER or a MANNEQUIN even with write permission, and asks GitHub about none of them", async () => {
    const { deps: levels, asked } = deps({ writer: "write" });

    expect([
      await reviewerIsTrusted(levels, REPO, {
        login: "writer",
        association: "FIRST_TIME_CONTRIBUTOR",
      }),
      await reviewerIsTrusted(levels, REPO, {
        login: "writer",
        association: "FIRST_TIMER",
      }),
      await reviewerIsTrusted(levels, REPO, {
        login: "writer",
        association: "MANNEQUIN",
      }),
      asked,
    ]).toEqual([false, false, false, []]);
  });

  it("does not trust a CONTRIBUTOR where no permission lookup is wired", async () => {
    expect(
      await reviewerIsTrusted({}, REPO, {
        login: "writer",
        association: "CONTRIBUTOR",
      }),
    ).toBe(false);
  });
});
