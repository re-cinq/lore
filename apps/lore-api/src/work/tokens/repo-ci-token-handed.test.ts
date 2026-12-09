import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { mintApiToken } from "./mint-token.js";
import { rotateRepoCiToken, type CiTokenRequest } from "./repo-ci-token.js";

interface CiToken {
  id: string;
  github_repo_id: string;
  handed: boolean;
  revoked: boolean;
}

const REPOS: Record<string, string> = { "acme/app": "101", "acme/web": "202" };

function lore() {
  const tokens: CiToken[] = [];
  const query = async (sql: string, params: unknown[] = []) => ({
    rows: answer(tokens, sql, params),
  });
  const pool = { query } as unknown as Pool;
  const mint = (request: Partial<CiTokenRequest>, repo = "acme/app") =>
    rotateRepoCiToken(pool, repo, unasked, {
      createdBy: "ana",
      ciAuth: "token",
      ...request,
    });

  const writtenByAnOlderLoreApi = () =>
    mintApiToken(pool, {
      name: "ci:acme/app",
      scopes: ["write"],
      createdBy: "ana",
      expiresAt: null,
      kind: "ci",
      githubRepoId: REPOS["acme/app"],
    });

  return { mint, tokens, writtenByAnOlderLoreApi };
}

async function unasked(): Promise<never> {
  throw new Error("GitHub is not asked for a repository whose id is recorded");
}

function answer(tokens: CiToken[], sql: string, params: unknown[]) {
  if (sql.startsWith("UPDATE pipeline.api_tokens SET revoked_at")) {
    const handedOnly = sql.includes("AND handed_to_person");

    tokens
      .filter((t) => t.github_repo_id === params[0])
      .filter((t) => !handedOnly || t.handed)
      .forEach((t) => (t.revoked = true));
  }

  if (sql.startsWith("UPDATE pipeline.api_tokens SET handed_to_person")) {
    tokens.filter((t) => t.id === params[0]).forEach((t) => (t.handed = true));
  }

  if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
    const id = `token-${tokens.length + 1}`;

    tokens.push({
      id,
      github_repo_id: params[12] as string,
      handed: false,
      revoked: false,
    });

    return [{ id }];
  }

  return sql.startsWith("SELECT github_id FROM lore.repos")
    ? [{ github_id: REPOS[params[0] as string] }]
    : [];
}

const states = (tokens: CiToken[]) =>
  tokens.map((t) => `${t.handed ? "handed" : "secret"}:${t.revoked}`);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rotateRepoCiToken on a token install", () => {
  it("leaves every earlier token of the repository accepted when the stations ask, and stores the new one as one the secret may hold", async () => {
    const { mint, tokens } = lore();

    await mint({ askedBy: "person" });
    await mint({ askedBy: "stations" });
    await mint({ askedBy: "stations" });

    expect(states(tokens)).toEqual([
      "handed:false",
      "secret:false",
      "secret:false",
    ]);
  });

  it("revokes the earlier tokens people were handed and none the secret may hold when a person asks, and stores the new one as handed to a person", async () => {
    const { mint, tokens } = lore();

    await mint({ askedBy: "person" });
    await mint({ askedBy: "stations" });
    await mint({ askedBy: "person" });

    expect(states(tokens)).toEqual([
      "handed:true",
      "secret:false",
      "handed:false",
    ]);
  });

  it("leaves a token accepted that was written with the column left out, as a lore-api of the release before writes it, when a person asks", async () => {
    const { mint, tokens, writtenByAnOlderLoreApi } = lore();

    await writtenByAnOlderLoreApi();
    await mint({ askedBy: "person" });
    await mint({ askedBy: "person" });

    expect(states(tokens)).toEqual([
      "secret:false",
      "handed:true",
      "handed:false",
    ]);
  });

  it("treats a request that does not say who asks as a person's", async () => {
    const { mint, tokens } = lore();

    await mint({ askedBy: "stations" });
    await mint({});
    await mint({});

    expect(states(tokens)).toEqual([
      "secret:false",
      "handed:true",
      "handed:false",
    ]);
  });

  it("revokes every earlier token, handed to a person or not, when the mint arrives with the shared install token, stores the new one as one the secret may hold, and warns that LORE_STATION_TOKEN is needed", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { mint, tokens } = lore();

    await mint({ askedBy: "person" });
    await mint({ askedBy: "stations" });
    await mint({ askedBy: "shared-token" });

    expect({
      states: states(tokens),
      warnings: warned.mock.calls.map((call) => String(call[0])),
    }).toEqual({
      states: ["handed:true", "secret:true", "secret:false"],
      warnings: [
        expect.stringMatching(/acme\/app.*shared.*LORE_STATION_TOKEN/),
      ],
    });
  });

  it("warns about no mint the stations or a person asked for", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { mint } = lore();

    await mint({ askedBy: "stations" });
    await mint({ askedBy: "person" });

    expect(warned).not.toHaveBeenCalled();
  });

  it("revokes no token of another repository, whoever asks", async () => {
    const { mint, tokens } = lore();

    await mint({ askedBy: "person" }, "acme/web");
    await mint({ askedBy: "stations" }, "acme/web");
    await mint({ askedBy: "person" });
    await mint({ askedBy: "shared-token" });

    expect(
      tokens.filter((t) => t.github_repo_id === "202").map((t) => t.revoked),
    ).toEqual([false, false]);
  });
});

describe("rotateRepoCiToken on an identity install", () => {
  it.each([
    ["stations", "secret"],
    ["shared-token", "secret"],
    ["person", "handed"],
  ] as const)(
    "revokes every earlier token when %s asks, and stores the new one as %s",
    async (askedBy, stored) => {
      const { mint, tokens } = lore();

      await mint({ askedBy, ciAuth: "identity" });
      await mint({ askedBy, ciAuth: "identity" });

      expect(states(tokens)).toEqual([`${stored}:true`, `${stored}:false`]);
    },
  );

  it("revokes a token the secret may hold, minted while the install was in token mode", async () => {
    const { mint, tokens } = lore();

    await mint({ askedBy: "stations" });
    await mint({ askedBy: "stations", ciAuth: "identity" });

    expect(states(tokens)).toEqual(["secret:true", "secret:false"]);
  });
});
