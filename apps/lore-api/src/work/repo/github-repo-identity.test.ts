import { describe, expect, it, vi } from "vitest";
import { getOctokit } from "../../outbound/github-client.js";
import {
  githubIdentity,
  githubNamesAnotherId,
} from "./github-repo-identity.js";

vi.mock("../../outbound/github-client.js", () => ({ getOctokit: vi.fn() }));

const answers = (id: string) => async () => ({
  id,
  ownerId: "2001",
  defaultBranch: "main",
});
const noAnswer = async (): Promise<never> => {
  throw new Error("Not Found");
};

describe("githubNamesAnotherId", () => {
  it("passes the recorded id 1001, and refuses id 4004 or a lookup GitHub does not answer", async () => {
    expect({
      sameId: await githubNamesAnotherId("acme/app", "1001", answers("1001")),
      anotherId: await githubNamesAnotherId(
        "acme/app",
        "1001",
        answers("4004"),
      ),
      unanswered: await githubNamesAnotherId("acme/app", "1001", noAnswer),
    }).toEqual({ sameId: false, anotherId: true, unanswered: true });
  });

  it.each(["organization_not_connected", "installation_suspended"])(
    "rethrows %s naming secondary-org instead of answering the lookup as unanswered",
    async (name) => {
      const refused = async (): Promise<never> => {
        throw new Error(`${name}: secondary-org`);
      };

      await expect(
        githubNamesAnotherId("secondary-org/svc", "1001", refused),
      ).rejects.toThrow(new Error(`${name}: secondary-org`));
    },
  );
});

describe("githubIdentity", () => {
  it("answers the repository's GitHub id, its owner's id and its default branch from one repository lookup that carries the caller's signal", async () => {
    const signal = new AbortController().signal;
    const get = vi.fn(async (_params: unknown) => ({
      data: { id: 1001, owner: { id: 2001 }, default_branch: "trunk" },
    }));

    vi.mocked(getOctokit).mockResolvedValue({
      rest: { repos: { get } },
    } as never);

    expect({
      identity: await githubIdentity("acme/app", signal),
      asked: get.mock.calls,
    }).toEqual({
      identity: { id: "1001", ownerId: "2001", defaultBranch: "trunk" },
      asked: [[{ owner: "acme", repo: "app", request: { signal } }]],
    });
  });
});
