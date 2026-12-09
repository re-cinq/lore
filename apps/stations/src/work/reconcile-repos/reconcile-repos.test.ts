import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import {
  MOVES_OFF,
  reconcileRepos,
  type WorkflowPass,
} from "./reconcile-repos.js";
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

  it("asks lore-api for no other repository after the first 503 and returns MOVES_OFF", async () => {
    const { deps, asked } = scene({
      "o/a": { status: 503, body: '{"error":"repository_moves_off"}' },
      "o/b": doc("moved", "kept"),
    });

    expect(await reconcileRepos(deps)).toBe(MOVES_OFF);
    expect(asked).toEqual(["o/a"]);
  });

  it("counts a 503 that does not say the moves are off as that repository's failure and goes on asking lore-api", async () => {
    const { deps, asked } = scene({
      "o/a": { status: 503, body: "upstream connect error" },
      "o/b": doc("moved", "kept"),
    });

    expect(await reconcileRepos(deps)).toBe(
      "repository moves: 1 moved (o/b), 0 pending, 1 failed (o/a)",
    );
    expect(asked).toEqual(["o/a", "o/b"]);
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

  it("asks for the secret deletion only of repositories whose answer says the shared token is withdrawn, and never of an answer without the field, a refusal or a foreign body", async () => {
    const { deps } = scene({
      "o/withdrawn": WITHDRAWN_MOVED,
      "o/failed-step": {
        status: 200,
        body: JSON.stringify({
          webhook: "failed",
          ci_auth: "kept",
          errors: ["app_no_webhook_permission"],
          shared_token_withdrawn: true,
        }),
      },
      "o/held": docWith("moved", { shared_token_withdrawn: false }),
      "o/old-api": doc("moved", "kept"),
      "o/word": docWith("moved", { shared_token_withdrawn: "true" }),
      "o/refused": { status: 500, body: '{"shared_token_withdrawn":true}' },
    });
    const dropped: string[] = [];

    await reconcileRepos({
      ...deps,
      dropSecret: async (repo) => void dropped.push(repo),
    });

    expect(dropped).toEqual(["o/withdrawn", "o/failed-step"]);
  });

  it("logs a failed secret deletion, names the repository after the tally without changing its outcome, and still asks the next repository", async () => {
    const { deps, logged } = scene({
      "o/a": WITHDRAWN_MOVED,
      "o/b": docWith("pending", { shared_token_withdrawn: true }),
    });
    const dropped: string[] = [];
    const summary = await reconcileRepos({
      ...deps,
      dropSecret: async (repo) => {
        dropped.push(repo);
        enforceTrue(
          repo !== "o/a",
          Error,
          "Resource not accessible by integration",
        );
      },
    });

    expect({ summary, dropped, logged }).toEqual({
      summary:
        "repository moves: 1 moved (o/a), 1 pending (o/b), 0 failed; LORE_INGEST_TOKEN not deleted: o/a",
      dropped: ["o/a", "o/b"],
      logged: [
        "o/a: LORE_INGEST_TOKEN not deleted: Error: Resource not accessible by integration",
      ],
    });
  });
});

function docWith(webhook: string, extra: Record<string, unknown>): RepoAnswer {
  return {
    status: 200,
    body: JSON.stringify({ webhook, ci_auth: "kept", errors: [], ...extra }),
  };
}

const WITHDRAWN_MOVED = docWith("moved", { shared_token_withdrawn: true });

describe("reconcileRepos and the workflow update case (#4340)", () => {
  const OFF = { status: 503, body: '{"error":"repository_moves_off"}' };

  function passes(answers: Record<string, RepoAnswer>) {
    const { deps, asked, logged } = scene(answers);
    const stepped: string[] = [];
    const dropped: string[] = [];

    return {
      asked,
      logged,
      stepped,
      dropped,
      deps: {
        ...deps,
        dropSecret: async (repo: string) => void dropped.push(repo),
        workflow: async (repo: string, pass: WorkflowPass) => {
          stepped.push(`${repo} moves ${pass.movesOn ? "on" : "off"}`);

          return true;
        },
      },
    };
  }

  it("asks lore-api once when the moves are off, skips the credential steps, and still runs the workflow step for every repository", async () => {
    const { deps, asked, stepped, dropped } = passes({
      "o/a": OFF,
      "o/b": WITHDRAWN_MOVED,
      "o/c": WITHDRAWN_MOVED,
    });

    expect({
      summary: await reconcileRepos(deps),
      asked,
      stepped,
      dropped,
    }).toEqual({
      summary: MOVES_OFF,
      asked: ["o/a"],
      stepped: ["o/a moves off", "o/b moves off", "o/c moves off"],
      dropped: [],
    });
  });

  it("tells the workflow step that the moves are on for a repository lore-api reconciled", async () => {
    const { deps, stepped } = passes({ "o/a": doc("moved", "kept") });

    await reconcileRepos(deps);

    expect(stepped).toEqual(["o/a moves on"]);
  });

  it("names a repository whose update failed with the moves off, logs why, and still updates the next one", async () => {
    const { deps, logged } = passes({ "o/a": OFF, "o/b": OFF, "o/c": OFF });
    const written: string[] = [];
    const summary = await reconcileRepos({
      ...deps,
      workflow: async (repo, pass) => {
        enforceTrue(repo !== "o/b", Error, "refusing to allow a GitHub App");
        written.push(repo);

        return pass.claimWrite();
      },
    });

    expect({ summary, written, logged }).toEqual({
      summary: `${MOVES_OFF}; workflow updates: 2 written (o/a, o/c), 1 failed (o/b)`,
      written: ["o/a", "o/c"],
      logged: [
        "o/b: workflow pull request failed: Error: refusing to allow a GitHub App",
      ],
    });
  });

  it("writes for at most 25 repositories a pass, counting a write that fails, passes over the repositories that need none, and names the ones left for the next pass", async () => {
    const repos = Array.from({ length: 40 }, (_, i) => `o/r${i + 10}`);
    const current = new Set(["o/r10", "o/r11", "o/r12"]);
    const { deps } = passes(
      Object.fromEntries(repos.map((repo) => [repo, doc("moved", "kept")])),
    );
    const allowed: string[] = [];

    const summary = await reconcileRepos({
      ...deps,
      workflow: async (repo, pass) => {
        if (current.has(repo)) {
          return true;
        }

        if (pass.claimWrite()) {
          allowed.push(repo);
          enforceTrue(repo !== "o/r13", Error, "write refused");
        }

        return true;
      },
    });

    expect({
      allowed: allowed.length,
      first: allowed[0],
      last: allowed.at(-1),
      note: summary.slice(summary.indexOf("; workflow updates")),
    }).toEqual({
      allowed: 25,
      first: "o/r13",
      last: "o/r37",
      note: `; workflow updates: 12 left for the next pass (${repos.slice(28).join(", ")})`,
    });
  });
});
