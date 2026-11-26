import { describe, expect, it } from "vitest";
import { MOVES_OFF, reconcileRepos } from "./reconcile-repos.js";
import type { RepoAnswer } from "../lib/repo-sweep.js";

const doc = (webhook: string, ci_auth: string, errors: string[] = []) => ({
  status: 200,
  body: JSON.stringify({ webhook, ci_auth, errors }),
});

function scene(answers: Record<string, RepoAnswer | Error>) {
  const asked: string[] = [];
  const logged: string[] = [];
  const deps = {
    repos: () => Promise.resolve(Object.keys(answers)),
    reconcile: (repo: string) => {
      asked.push(repo);
      const answer = answers[repo];

      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    },
    log: (line: string) => logged.push(line),
  };

  return { deps, asked, logged };
}

describe("reconcileRepos", () => {
  it("asks each repository in order and tallies moved and pending", async () => {
    const { deps, asked } = scene({
      "o/a": doc("moved", "kept"),
      "o/b": doc("pending", "set"),
    });

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 1 moved (o/a), 1 pending (o/b), 0 failed",
    );
    expect(asked).toEqual(["o/a", "o/b"]);
  });

  it("counts a refusal, a dropped socket, a failed step and a foreign body as failed and still asks the rest", async () => {
    const { deps, asked, logged } = scene({
      "o/a": { status: 403, body: "no" },
      "o/b": new Error("socket hang up"),
      "o/c": doc("failed", "set", ["app_no_webhook_permission"]),
      "o/e": { status: 200, body: "<html>" },
      "o/d": doc("moved", "kept"),
    });

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 1 moved (o/d), 0 pending, 4 failed (o/a, o/b, o/c, o/e)",
    );
    expect({
      asked,
      loggedCount: logged.length,
      secondLineNamesSocket: logged[1].includes("socket hang up"),
      thirdLineNamesReason: logged[2].includes("app_no_webhook_permission"),
    }).toEqual({
      asked: ["o/a", "o/b", "o/c", "o/e", "o/d"],
      loggedCount: 4,
      secondLineNamesSocket: true,
      thirdLineNamesReason: true,
    });
  });

  it("stops at the first 503 and returns MOVES_OFF", async () => {
    const { deps, asked } = scene({
      "o/a": { status: 503, body: '{"error":"repository_moves_off"}' },
      "o/b": doc("moved", "kept"),
    });

    expect(await reconcileRepos(deps)).toBe(MOVES_OFF);
    expect(asked).toEqual(["o/a"]);
  });

  it("counts a 200 whose fields hold values the reconcile route never answers as failed, logs it, and still asks the next repository", async () => {
    const { deps, asked, logged } = scene({
      "o/a": doc("done", "whatever"),
      "o/b": doc("moved", "kept"),
    });

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 1 moved (o/b), 0 pending, 1 failed (o/a)",
    );
    expect({
      asked,
      loggedForA: logged.some((l) => l.startsWith("o/a")),
    }).toEqual({
      asked: ["o/a", "o/b"],
      loggedForA: true,
    });
  });
});
