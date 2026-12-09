import { describe, expect, it } from "vitest";
import type { RepoAnswer } from "../lib/repo-sweep.js";
import { repoPackSyncSweep } from "./repo-pack-sync-sweep.js";

function scene(answers: Record<string, RepoAnswer | Error>) {
  const asked: string[] = [];

  return {
    asked,
    sweep: () =>
      repoPackSyncSweep(Object.keys(answers), (repo) => {
        asked.push(repo);
        const answer = answers[repo];

        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      }),
  };
}

const applied: RepoAnswer = {
  status: 200,
  body: '{"status":"applied","commit":"9a7b72d","changed":["variant/reviewer"],"refused":[]}',
};
const unchanged: RepoAnswer = {
  status: 200,
  body: '{"status":"unchanged","commit":"9a7b72d"}',
};

describe("repoPackSyncSweep", () => {
  it("tallies acme/a applied, acme/b unchanged and acme/c's 500 refused, and asks all three", async () => {
    const { asked, sweep } = scene({
      "acme/a": applied,
      "acme/b": unchanged,
      "acme/c": { status: 500, body: "boom" },
    });

    expect(await sweep()).toBe(
      "3 repositories: 1 applied (acme/a), 1 unchanged (acme/b), 0 failed, 0 lease held, 1 refused (acme/c)",
    );
    expect(asked).toEqual(["acme/a", "acme/b", "acme/c"]);
  });

  it("counts acme/a's dropped socket as refused and still asks acme/b", async () => {
    const { asked, sweep } = scene({
      "acme/a": new Error("socket hang up"),
      "acme/b": unchanged,
    });

    expect(await sweep()).toBe(
      "2 repositories: 0 applied, 1 unchanged (acme/b), 0 failed, 0 lease held, 1 refused (acme/a)",
    );
    expect(asked).toEqual(["acme/a", "acme/b"]);
  });

  it("counts a failed sync as failed and a held lease as lease held", async () => {
    const { sweep } = scene({
      "acme/a": {
        status: 200,
        body: '{"status":"failed","error":"HTTP 502"}',
      },
      "acme/b": { status: 200, body: '{"skipped":"lease held"}' },
    });

    expect(await sweep()).toBe(
      "2 repositories: 0 applied, 0 unchanged, 1 failed (acme/a), 1 lease held (acme/b), 0 refused",
    );
  });

  it("answers 0 of everything and asks nothing when no repository is onboarded", async () => {
    const { asked, sweep } = scene({});

    expect(await sweep()).toBe(
      "0 repositories: 0 applied, 0 unchanged, 0 failed, 0 lease held, 0 refused",
    );
    expect(asked).toEqual([]);
  });
});
