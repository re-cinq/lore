import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { registerRepoGuard } from "../../http/repo-guard.js";
import { repoCiTokenRoute } from "./ci-token.js";

const ADMIN = "legacy-admin-token";
const EARLIER_KEY = "earlier-key-hash";
const ENV_KEYS = ["LORE_INGEST_TOKEN", "LORE_CI_IDENTITY_TOKENS"] as const;
const saved: Record<string, string | undefined> = {};

interface CiKey {
  token_hash: string;
  revoked: boolean;
}

function lore() {
  const keys: CiKey[] = [{ token_hash: EARLIER_KEY, revoked: false }];
  const recordedModes: unknown[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("UPDATE pipeline.api_tokens SET revoked_at")) {
      keys.forEach((key) => (key.revoked = true));
    }

    if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
      keys.push({ token_hash: params[1] as string, revoked: false });

      return { rows: [{ id: "new" }] };
    }

    if (sql.startsWith("UPDATE lore.repos SET ci_auth_mode")) {
      recordedModes.push(params[1]);
    }

    return {
      rows: sql.startsWith("SELECT github_id FROM lore.repos")
        ? [{ github_id: "101" }]
        : [],
    };
  };
  const pool = { query } as unknown as Pool;
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  registerRepoGuard(server, { canOpen: async () => true });
  server.route(
    repoCiTokenRoute(
      () => pool,
      async () => ({ id: "101", ownerId: "7", defaultBranch: "main" }),
    ),
  );

  const ask = async (query = "") => {
    const answer = await server.inject({
      method: "POST",
      url: `/api/repos/acme/app/ci-token${query}`,
      headers: { authorization: `Bearer ${ADMIN}` },
    });

    return {
      status: answer.statusCode,
      body: JSON.parse(answer.payload) as { token?: string; ci_auth?: string },
    };
  };

  return { ask, keys, recordedModes };
}

function installSetTo(identityTokens: "true" | "false") {
  process.env.LORE_CI_IDENTITY_TOKENS = identityTokens;
}

beforeEach(() => {
  ENV_KEYS.forEach((key) => (saved[key] = process.env[key]));
  process.env.LORE_INGEST_TOKEN = ADMIN;
});

afterEach(() => {
  ENV_KEYS.forEach((key) => {
    delete process.env[key];

    if (saved[key] !== undefined) {
      process.env[key] = saved[key];
    }
  });
});

describe("POST /api/repos/{owner}/{repo}/ci-token?purpose=repair", () => {
  it("answers the mode of an identity install with 200 and no key, revoking nothing and recording nothing", async () => {
    installSetTo("true");
    const { ask, keys, recordedModes } = lore();

    expect({
      answer: await ask("?purpose=repair"),
      keys,
      recordedModes,
    }).toEqual({
      answer: {
        status: 200,
        body: { token: "", ci_auth: "identity", workflow_moved: false },
      },
      keys: [{ token_hash: EARLIER_KEY, revoked: false }],
      recordedModes: [],
    });
  });

  it("rotates the key of a token install as it does without a purpose", async () => {
    installSetTo("false");
    const { ask, keys, recordedModes } = lore();
    const answer = await ask("?purpose=repair");

    expect({
      status: answer.status,
      ciAuth: answer.body.ci_auth,
      minted: (answer.body.token ?? "").length > 0,
      revoked: keys.map((key) => key.revoked),
      recordedModes,
    }).toEqual({
      status: 201,
      ciAuth: "token",
      minted: true,
      revoked: [true, false],
      recordedModes: ["token"],
    });
  });

  it("still mints a key for onboarding on an identity install, which asks with no purpose", async () => {
    installSetTo("true");
    const { ask, keys, recordedModes } = lore();
    const answer = await ask();

    expect({
      status: answer.status,
      minted: (answer.body.token ?? "").length > 0,
      revoked: keys.map((key) => key.revoked),
      recordedModes,
    }).toEqual({
      status: 201,
      minted: true,
      revoked: [true, false],
      recordedModes: ["identity"],
    });
  });

  it("refuses a purpose it does not know with 400, minting nothing", async () => {
    installSetTo("true");
    const { ask, keys } = lore();

    expect({ status: (await ask("?purpose=other")).status, keys }).toEqual({
      status: 400,
      keys: [{ token_hash: EARLIER_KEY, revoked: false }],
    });
  });
});
