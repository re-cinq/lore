import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configureIngestCallback } from "./onboard-ingest-callback.js";

const ORIGINAL_INGEST_URL = process.env.LORE_INGEST_URL;

describe("configureIngestCallback", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_URL = "https://lore.example.test";
  });

  afterEach(() => {
    if (ORIGINAL_INGEST_URL === undefined) {
      delete process.env.LORE_INGEST_URL;

      return;
    }
    process.env.LORE_INGEST_URL = ORIGINAL_INGEST_URL;
  });

  // lore:validates specs/machine-callers-own-credentials/spec.md#FR-274
  it("writes no LORE_INGEST_TOKEN secret when the install is identity-token mode", async () => {
    const secrets: string[] = [];
    const variables = new Map<string, string>();

    const failures = await configureIngestCallback(
      {
        setRepoVariable: (name, value) => {
          variables.set(name, value);

          return Promise.resolve();
        },
        setRepoSecret: (name) => {
          secrets.push(name);

          return Promise.resolve();
        },
      },
      () => Promise.resolve({ token: "unused", ciAuth: "identity" }),
    );

    expect({
      failures,
      secrets,
      ciAuth: variables.get("LORE_CI_AUTH"),
    }).toEqual({ failures: [], secrets: [], ciAuth: "identity" });
  });
});
