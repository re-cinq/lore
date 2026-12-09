import type { Octokit } from "octokit";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { confirmedGithubName } from "./confirmed-github-name.js";

function scene(
  heldId: string | null,
  onGithub: { id: number },
  rows = [{ full_name: "acme/app", github_id: heldId }],
) {
  const asked: string[] = [];
  const pool = {
    query: (sql: string, [name]: string[]) =>
      Promise.resolve({
        rows: rows.filter((row) =>
          sql.includes("lower(full_name) = lower($1)")
            ? row.full_name.toLowerCase() === name.toLowerCase()
            : row.full_name === name,
        ),
      }),
  } as unknown as Pool;
  const octokit = {
    request: (_route: string, { owner, repo }: Record<string, string>) => {
      asked.push(`${owner}/${repo}`);

      return Promise.resolve({
        data: { id: onGithub.id, full_name: `${owner}/${repo}` },
      });
    },
  } as unknown as Octokit;

  return { pool, octokit, asked };
}

const refusal = (err: unknown) => ({
  status: (err as { output?: { statusCode?: number } }).output?.statusCode,
  message: (err as Error).message,
});

describe("confirmedGithubName", () => {
  it("refuses with 409 the stored name acme/app, sent as github_repo or with none, when GitHub answers it with repository 2 and its row holds repository 1", async () => {
    const outcomes = [];

    for (const named of [undefined, "acme/app"]) {
      const { pool, octokit } = scene("1", { id: 2 });

      outcomes.push(
        await confirmedGithubName(pool, octokit, {
          stored: "acme/app",
          named,
        }).catch(refusal),
      );
    }

    expect(outcomes).toEqual(
      Array.from({ length: 2 }, () => ({
        status: 409,
        message:
          "acme/app is GitHub repository 2, and the row of acme/app holds repository 1",
      })),
    );
  });

  it("answers the stored name acme/app when no github_repo is sent and GitHub answers it with the repository id its row holds", async () => {
    const { pool, octokit, asked } = scene("1", { id: 1 });

    expect({
      confirmed: await confirmedGithubName(pool, octokit, {
        stored: "acme/app",
        named: undefined,
      }),
      asked,
    }).toEqual({
      confirmed: { stored: "acme/app", github: "acme/app", found: true },
      asked: ["acme/app"],
    });
  });

  it("answers the stored name acme/app without asking GitHub when its row holds no repository id and no other name is sent, and refuses another name with 409", async () => {
    const { pool, octokit, asked } = scene(null, { id: 2 });
    const kept = await confirmedGithubName(pool, octokit, {
      stored: "acme/app",
      named: undefined,
    });
    const askedForKept = [...asked];
    const other = await confirmedGithubName(pool, octokit, {
      stored: "acme/app",
      named: "acme/other",
    }).catch(refusal);

    expect({ kept, askedForKept, other: other }).toEqual({
      kept: { stored: "acme/app", github: "acme/app", found: true },
      askedForKept: [],
      other: {
        status: 409,
        message:
          "acme/other is GitHub repository 2, and the row of acme/app holds no repository id",
      },
    });
  });

  it("finds the row of acme/app for the path name Acme/App, asks GitHub for the stored name, and refuses with 409 when GitHub answers it with repository 2 while the row holds repository 1", async () => {
    const matching = scene("1", { id: 1 });
    const other = scene("1", { id: 2 });
    const asked = { stored: "Acme/App", named: undefined };

    expect({
      confirmed: await confirmedGithubName(
        matching.pool,
        matching.octokit,
        asked,
      ),
      askedOfGithub: matching.asked,
      refused: await confirmedGithubName(
        other.pool,
        other.octokit,
        asked,
      ).catch(refusal),
    }).toEqual({
      confirmed: { stored: "acme/app", github: "acme/app", found: true },
      askedOfGithub: ["acme/app"],
      refused: {
        status: 409,
        message:
          "acme/app is GitHub repository 2, and the row of acme/app holds repository 1",
      },
    });
  });

  it("answers the path name acme/gone as not found, without asking GitHub, when no row holds it in any letter case", async () => {
    const { pool, octokit, asked } = scene("1", { id: 1 });

    expect({
      confirmed: await confirmedGithubName(pool, octokit, {
        stored: "acme/gone",
        named: undefined,
      }),
      asked,
    }).toEqual({
      confirmed: { stored: "acme/gone", github: "acme/gone", found: false },
      asked: [],
    });
  });
});
