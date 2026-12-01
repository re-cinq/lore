import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureIngestCallback,
  repairIngest,
} from "./onboard-ingest-callback.js";

const ORIGINAL_INGEST_URL = process.env.LORE_INGEST_URL;

function recordingSettings() {
  const variables: string[] = [];
  const secrets: string[] = [];

  return {
    variables,
    secrets,
    settings: {
      setRepoVariable: (name: string, value: string) => {
        variables.push(`${name}=${value}`);

        return Promise.resolve();
      },
      setRepoSecret: (name: string, value: string) => {
        secrets.push(`${name}=${value}`);

        return Promise.resolve();
      },
    },
  };
}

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

describe("repairIngest", () => {
  it("sets LORE_INGEST_URL alone on an install in identity mode: no LORE_CI_AUTH, no secret", async () => {
    const { settings, variables, secrets } = recordingSettings();

    expect({
      outcome: await repairIngest(settings, () =>
        Promise.resolve({ ciAuth: "identity", token: null }),
      ),
      variables,
      secrets,
    }).toEqual({
      outcome: { failures: [], ciAuth: "identity", keyWritten: false },
      variables: ["LORE_INGEST_URL=https://lore.example.test"],
      secrets: [],
    });
  });

  it("writes the repository's key on an install in token mode, and still sets no LORE_CI_AUTH", async () => {
    const { settings, variables, secrets } = recordingSettings();

    expect({
      outcome: await repairIngest(settings, () =>
        Promise.resolve({ ciAuth: "token", token: "ci-key" }),
      ),
      variables,
      secrets,
    }).toEqual({
      outcome: { failures: [], ciAuth: "token", keyWritten: true },
      variables: ["LORE_INGEST_URL=https://lore.example.test"],
      secrets: ["LORE_INGEST_TOKEN=ci-key"],
    });
  });

  it("answers no key written when the secret could not be set, or lore-api could not be asked", async () => {
    const { settings } = recordingSettings();
    const refusing = {
      ...settings,
      setRepoSecret: () => Promise.reject(new Error("403")),
    };

    expect([
      await repairIngest(refusing, () =>
        Promise.resolve({ ciAuth: "token", token: "ci-key" }),
      ),
      await repairIngest(settings, () =>
        Promise.reject(new Error("lore-api answered 503")),
      ),
    ]).toEqual([
      {
        failures: [
          "the `LORE_INGEST_TOKEN` repo secret could not be set: 403",
          "the repository's earlier CI key is already revoked and the new key was not stored, so its `LORE_INGEST_TOKEN` repo secret is stale until the repair runs again",
        ],
        ciAuth: "token",
        keyWritten: false,
      },
      {
        failures: [expect.stringContaining("lore-api answered 503")],
        ciAuth: null,
        keyWritten: false,
      },
    ]);
  });
});

describe("configureIngestCallback, which onboarding uses", () => {
  it("still sets LORE_CI_AUTH from the key lore-api minted, on an install in either mode", async () => {
    const identity = recordingSettings();
    const token = recordingSettings();

    await configureIngestCallback(identity.settings, () =>
      Promise.resolve({ token: "unused", ciAuth: "identity" }),
    );
    await configureIngestCallback(token.settings, () =>
      Promise.resolve({ token: "ci-key", ciAuth: "token" }),
    );

    expect({
      identity: [identity.variables, identity.secrets],
      token: [token.variables, token.secrets],
    }).toEqual({
      identity: [
        ["LORE_INGEST_URL=https://lore.example.test", "LORE_CI_AUTH=identity"],
        [],
      ],
      token: [
        ["LORE_INGEST_URL=https://lore.example.test", "LORE_CI_AUTH=token"],
        ["LORE_INGEST_TOKEN=ci-key"],
      ],
    });
  });
});
