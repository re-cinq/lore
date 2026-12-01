import { describe, it, expect } from "vitest";
import { handleFloorGitCredential } from "./git-credential.js";

const TOKEN = "floor-shared-token";

describe("handleFloorGitCredential on a repository whose identity is refused", () => {
  it("answers 403 repo-identity-unresolved and mints nothing", async () => {
    const minted: string[] = [];
    const result = await handleFloorGitCredential(
      {
        tokens: [TOKEN],
        mint: async (repo) => {
          minted.push(repo);

          return "ghs_fresh";
        },
        isOnboarded: async () => true,
        identityRefused: async () => true,
        audit: async () => {},
      },
      TOKEN,
      {
        repoUrl: "https://github.com/re-cinq/lore",
        access: "read",
        runId: "run-1",
        visitId: "visit-1",
      },
    );

    expect({ result, minted }).toEqual({
      result: { code: 403, body: { error: "repo-identity-unresolved" } },
      minted: [],
    });
  });

  it("answers 403 repo-identity-unresolved and mints nothing for a run the floor says its schedule started", async () => {
    const minted: string[] = [];
    const result = await handleFloorGitCredential(
      {
        tokens: [TOKEN],
        mint: async (repo) => {
          minted.push(repo);

          return "ghs_fresh";
        },
        isOnboarded: async () => true,
        identityRefused: async () => true,
        audit: async () => {},
        runStart: async () => null,
        runRepo: async () => ({ repo: "github.com/re-cinq/lore" }),
      },
      TOKEN,
      {
        repoUrl: "https://github.com/re-cinq/lore",
        access: "read",
        runId: "run-1",
        visitId: "visit-1",
        start: { kind: "schedule", name: "nightly-digest" },
      },
    );

    expect({ result, minted }).toEqual({
      result: { code: 403, body: { error: "repo-identity-unresolved" } },
      minted: [],
    });
  });

  it.each(["organization_not_connected", "installation_suspended"])(
    "answers 409 %s and mints nothing when the identity check is refused for secondary-org's installation",
    async (name) => {
      const minted: string[] = [];
      const result = await handleFloorGitCredential(
        {
          tokens: [TOKEN],
          mint: async (repo) => {
            minted.push(repo);

            return "ghs_fresh";
          },
          isOnboarded: async () => true,
          identityRefused: async () => {
            throw new Error(`${name}: secondary-org`);
          },
          audit: async () => {},
        },
        TOKEN,
        {
          repoUrl: "https://github.com/secondary-org/svc",
          access: "read",
          runId: "run-1",
          visitId: "visit-1",
        },
      );

      expect({ result, minted }).toEqual({
        result: { code: 409, body: { error: name } },
        minted: [],
      });
    },
  );
});
