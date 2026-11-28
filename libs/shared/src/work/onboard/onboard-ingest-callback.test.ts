import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configureIngestCallback } from "./onboard-ingest-callback.js";

const ORIGINAL_INGEST_URL = process.env.LORE_INGEST_URL;

function recordingSettings() {
  const variables = new Map<string, string>();
  const secrets: string[] = [];

  return {
    variables,
    secrets,
    settings: {
      setRepoVariable: (name: string, value: string) => {
        variables.set(name, value);

        return Promise.resolve();
      },
      setRepoSecret: (name: string) => {
        secrets.push(name);

        return Promise.resolve();
      },
    },
  };
}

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

  it("writes no LORE_INGEST_URL variable and reports http://localhost:3001 as a gap, still writing the other values", async () => {
    process.env.LORE_INGEST_URL = "http://localhost:3001";
    const { settings, variables, secrets } = recordingSettings();

    const failures = await configureIngestCallback(settings, () =>
      Promise.resolve({ token: "ci-key", ciAuth: "token" }),
    );

    expect({
      failures,
      ingestUrl: variables.get("LORE_INGEST_URL"),
      ciAuth: variables.get("LORE_CI_AUTH"),
      secrets,
    }).toEqual({
      failures: [
        expect.stringMatching(
          /(?=.*LORE_INGEST_URL)(?=.*http:\/\/localhost:3001)/,
        ),
      ],
      ingestUrl: undefined,
      ciAuth: "token",
      secrets: ["LORE_INGEST_TOKEN"],
    });
  });

  it("writes no LORE_INGEST_URL variable and reports http://lore-api.lore-api.svc:3001 as a gap", async () => {
    process.env.LORE_INGEST_URL = "http://lore-api.lore-api.svc:3001";
    const { settings, variables } = recordingSettings();

    const failures = await configureIngestCallback(settings, () =>
      Promise.resolve({ token: "ci-key", ciAuth: "token" }),
    );

    expect({
      failures,
      ingestUrl: variables.get("LORE_INGEST_URL"),
    }).toEqual({
      failures: [
        expect.stringMatching(
          /(?=.*LORE_INGEST_URL)(?=.*http:\/\/lore-api\.lore-api\.svc:3001)/,
        ),
      ],
      ingestUrl: undefined,
    });
  });

  it("reports an unset LORE_INGEST_URL as not configured and writes no variable for it", async () => {
    delete process.env.LORE_INGEST_URL;
    const { settings, variables } = recordingSettings();

    const failures = await configureIngestCallback(settings, () =>
      Promise.resolve({ token: "ci-key", ciAuth: "token" }),
    );

    expect({
      failures,
      ingestUrl: variables.get("LORE_INGEST_URL"),
    }).toEqual({
      failures: [expect.stringContaining("is not configured")],
      ingestUrl: undefined,
    });
  });
});
