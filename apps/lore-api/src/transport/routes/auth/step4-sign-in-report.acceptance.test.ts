import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };

describe("Step 4 success criteria: sign-in and operator report", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#SC-033",
  })(
    "SC-033: the settings route never returns the shared admin token, even when it is stored as a setting",
    async () => {
      const pool = makePool();

      pool.query.mockImplementation(async (sql: string) => {
        if (sql.includes("INSERT INTO lore.settings")) {
          return { rows: [] };
        }

        if (sql.includes("lore.settings")) {
          return {
            rows: [
              { key: "ingest_token", value: LEGACY_TOKEN },
              { key: "api_url", value: "https://lore.example.com" },
            ],
          };
        }

        return { rows: sql.includes("lore.repos") ? [{ count: 1 }] : [] };
      });
      const reply = await buildServer(() => pool as never).inject({
        method: "GET",
        url: "/api/settings",
        headers: AUTH,
      });
      const body = reply.result as { settings: Array<{ key: string }> };

      expect({
        status: reply.statusCode,
        keys: body.settings.map((entry) => entry.key),
        leaked: String(reply.payload).includes(LEGACY_TOKEN),
      }).toEqual({ status: 200, keys: ["api_url"], leaked: false });
    },
  );
});
