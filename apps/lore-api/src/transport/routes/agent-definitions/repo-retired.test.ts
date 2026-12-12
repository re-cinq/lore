import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const REPLACED =
  "A repository's agents are no longer edited in the web UI or through this API. Change one with a file in the repository's .lore/agents/ folder (.lore/agents/<name>.md), merged to its default branch.";

const call = (
  method: "POST" | "PUT" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
) => {
  const pool = makePool();

  return buildServer(() => pool as never).inject({
    method,
    url,
    headers: AUTH,
    payload,
  });
};

const refusal = (res: { statusCode: number; result: unknown }) => ({
  status: res.statusCode,
  body: res.result,
});

describe("retired repository agent-definition writes", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers 410 naming .lore/agents/ to POST /api/repos/o/r/agent-definitions", async () => {
    const res = await call("POST", "/api/repos/o/r/agent-definitions", {
      name: "fix-ci",
    });

    expect(refusal(res)).toEqual({ status: 410, body: { error: REPLACED } });
  });

  it("answers 410 naming .lore/agents/ to PUT /api/repos/o/r/agent-definitions/fix-ci", async () => {
    const res = await call("PUT", "/api/repos/o/r/agent-definitions/fix-ci", {
      model: "claude-opus-4-8",
    });

    expect(refusal(res)).toEqual({ status: 410, body: { error: REPLACED } });
  });

  it("answers 410 naming .lore/agents/ to DELETE /api/repos/o/r/agent-definitions/fix-ci", async () => {
    const res = await call("DELETE", "/api/repos/o/r/agent-definitions/fix-ci");

    expect(refusal(res)).toEqual({ status: 410, body: { error: REPLACED } });
  });

  it("answers 410, not an approval-pull-request refusal, to a PUT of fix-ci setting image ghcr.io/acme/agent:3 with no approval header", async () => {
    const res = await call("PUT", "/api/repos/o/r/agent-definitions/fix-ci", {
      image: "ghcr.io/acme/agent:3",
    });

    expect(refusal(res)).toEqual({ status: 410, body: { error: REPLACED } });
  });
});
