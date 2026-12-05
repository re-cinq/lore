import { describe, expect, it } from "vitest";
import {
  REPO_PACK_CHECK_EVENTS,
  repoPackCheckHandlers,
  repoPackCheckLine,
} from "./repo-pack-check-handlers.js";

function scene(answer: () => Promise<string> = async () => "passed") {
  const checked: string[] = [];
  const handlers = repoPackCheckHandlers({
    check: (repo, pullNumber) => {
      checked.push(`${repo}#${String(pullNumber)}`);

      return answer();
    },
  });

  return {
    checked,
    on: (event: string, params: Record<string, unknown>) =>
      handlers.get(event)?.(params),
  };
}

describe("repoPackCheckHandlers", () => {
  it("answers a pull request that is opened, pushed to or reopened, and no other event", () => {
    expect({
      events: REPO_PACK_CHECK_EVENTS,
      handled: [...repoPackCheckHandlers({ check: async () => "" }).keys()],
    }).toEqual({
      events: [
        "github.pull_request.opened",
        "github.pull_request.synchronize",
        "github.pull_request.reopened",
      ],
      handled: [
        "github.pull_request.opened",
        "github.pull_request.synchronize",
        "github.pull_request.reopened",
      ],
    });
  });

  it.each(REPO_PACK_CHECK_EVENTS)(
    "asks lore-api to check pull request 7 of acme/widgets on %s",
    async (event) => {
      const { checked, on } = scene();

      await on(event, { repo: "acme/widgets", pr_number: 7 });

      expect(checked).toEqual(["acme/widgets#7"]);
    },
  );

  it("asks nothing for an event that names no repository", async () => {
    const { checked, on } = scene();

    await on("github.pull_request.opened", { pr_number: 7 });

    expect(checked).toEqual([]);
  });

  it.each([undefined, "7", 0, -1, 1.5])(
    "asks nothing for an event whose pull request number is %j",
    async (number) => {
      const { checked, on } = scene();

      await on("github.pull_request.opened", {
        repo: "acme/widgets",
        pr_number: number,
      });

      expect(checked).toEqual([]);
    },
  );

  it("fails the delivery with lore-api's error, so the bus tries the check again", async () => {
    const { on } = scene(() => Promise.reject(new Error("lore-api 503")));

    await expect(
      on("github.pull_request.synchronize", {
        repo: "acme/widgets",
        pr_number: 7,
      }),
    ).rejects.toThrow(new Error("lore-api 503"));
  });
});

describe("repoPackCheckLine", () => {
  it("reads failed with 2 refused files from lore-api's 200", () => {
    expect(
      repoPackCheckLine({
        status: 200,
        body: JSON.stringify({
          status: "failed",
          refused: [
            { path: ".lore/agents/a.md", reason: "no" },
            { path: ".lore/skills/b.md", reason: "no" },
          ],
        }),
      }),
    ).toBe("failed, 2 refused");
  });

  it("reads untouched with 0 refused files", () => {
    expect(
      repoPackCheckLine({
        status: 200,
        body: '{"status":"untouched","refused":[]}',
      }),
    ).toBe("untouched, 0 refused");
  });

  it.each([500, 503, 429])(
    "throws HTTP %s with what lore-api said, so the delivery is tried again",
    (status) => {
      expect(() =>
        repoPackCheckLine({ status, body: '{"error":"later"}' }),
      ).toThrow(new Error(`HTTP ${String(status)} {"error":"later"}`));
    },
  );

  it.each([400, 403, 404])(
    "reads HTTP %s as a line and does not throw, since asking again would be refused again",
    (status) => {
      expect(repoPackCheckLine({ status, body: '{"error":"no"}' })).toBe(
        `HTTP ${String(status)} {"error":"no"}`,
      );
    },
  );

  it("keeps the first 300 characters of a 400 whose body is 500 characters long", () => {
    expect(repoPackCheckLine({ status: 400, body: "x".repeat(500) })).toBe(
      `HTTP 400 ${"x".repeat(300)}`,
    );
  });

  it("keeps the first 300 characters of a 503 it throws and of a 200 it cannot read", () => {
    const body = "x".repeat(500);

    expect([
      errorOf(() => repoPackCheckLine({ status: 503, body })),
      errorOf(() => repoPackCheckLine({ status: 200, body })),
    ]).toEqual([
      `HTTP 503 ${"x".repeat(300)}`,
      `200 with an unreadable answer: ${"x".repeat(300)}`,
    ]);
  });

  it.each(["<html>", '{"status":7}'])(
    "throws on a 200 whose body %s is not a check result",
    (body) => {
      expect(() => repoPackCheckLine({ status: 200, body })).toThrow(
        new Error(`200 with an unreadable answer: ${body}`),
      );
    },
  );
});

function errorOf(run: () => unknown): string {
  try {
    run();

    return "";
  } catch (error) {
    return (error as Error).message;
  }
}
