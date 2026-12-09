import type { Octokit } from "octokit";
import { describe, expect, it } from "vitest";
import {
  installationOfRepo,
  repoNamedOnGithub,
} from "./platform-github-repo-installation.js";

function clientAnswering(answer: (route: string, params: unknown) => unknown): {
  client: Octokit;
  asked: unknown[][];
} {
  const asked: unknown[][] = [];
  const request = (route: string, params: unknown) => {
    asked.push([route, params]);

    return Promise.resolve(answer(route, params));
  };

  return { client: { request } as unknown as Octokit, asked };
}

function answers404(): never {
  throw Object.assign(new Error("Not Found"), { status: 404 });
}

describe("what GitHub says of a repository's name and of the installation that holds it", () => {
  it("answers the numeric id and the full name GitHub gives for acme/app", async () => {
    const { client, asked } = clientAnswering(() => ({
      data: { id: 9001, full_name: "acme/app" },
    }));

    expect({
      named: await repoNamedOnGithub(client, "acme/app"),
      asked,
    }).toEqual({
      named: { id: 9001, fullName: "acme/app" },
      asked: [["GET /repos/{owner}/{repo}", { owner: "acme", repo: "app" }]],
    });
  });

  it("answers the installation that holds acme/app and that it is not suspended", async () => {
    const { client, asked } = clientAnswering(() => ({
      data: { id: 42, suspended_at: null },
    }));

    expect({
      held: await installationOfRepo(client, "acme/app"),
      asked,
    }).toEqual({
      held: { id: "42", suspended: false },
      asked: [
        [
          "GET /repos/{owner}/{repo}/installation",
          { owner: "acme", repo: "app" },
        ],
      ],
    });
  });

  it("answers a suspended installation as suspended", async () => {
    const { client } = clientAnswering(() => ({
      data: { id: 42, suspended_at: "2026-12-01T00:00:00Z" },
    }));

    expect(await installationOfRepo(client, "acme/app")).toEqual({
      id: "42",
      suspended: true,
    });
  });

  it("answers null when no installation of the App holds acme/app", async () => {
    const { client } = clientAnswering(answers404);

    expect(await installationOfRepo(client, "acme/app")).toBeNull();
  });

  it("throws on any other failure of the installation read instead of calling the repository unheld", async () => {
    const { client } = clientAnswering(() => {
      throw Object.assign(new Error("Bad Gateway"), { status: 502 });
    });

    await expect(installationOfRepo(client, "acme/app")).rejects.toMatchObject({
      message: "Bad Gateway",
      status: 502,
    });
  });
});
