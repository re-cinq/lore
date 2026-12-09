import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureIngestCallback,
  repairIngest,
} from "./onboard-ingest-callback.js";

const WHAT_IS_KNOWN =
  "Lore revoked no earlier CI key when it minted the new one (as long as the stations use their own `LORE_STATION_TOKEN`), GitHub may or may not have stored the new key, and the repository's next CI run shows which key it sends";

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
          WHAT_IS_KNOWN,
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

  it("reports a secret that could not be written with what is known: nothing was revoked, GitHub may hold either key, and the next CI run shows which", async () => {
    const { settings } = recordingSettings();
    const refusing = {
      ...settings,
      setRepoSecret: () => Promise.reject(new Error("socket hang up")),
    };

    expect(
      await configureIngestCallback(refusing, () =>
        Promise.resolve({ token: "ci-key", ciAuth: "token" }),
      ),
    ).toEqual([
      "the `LORE_INGEST_TOKEN` repo secret could not be set: socket hang up",
      WHAT_IS_KNOWN,
    ]);
  });

  it("says nothing about revoked keys or a stale secret when the write fails", async () => {
    const { settings } = recordingSettings();
    const refusing = {
      ...settings,
      setRepoSecret: () => Promise.reject(new Error("403")),
    };
    const reported = [
      ...(await configureIngestCallback(refusing, () =>
        Promise.resolve({ token: "ci-key", ciAuth: "token" }),
      )),
      ...(
        await repairIngest(refusing, () =>
          Promise.resolve({ ciAuth: "token", token: "ci-key" }),
        )
      ).failures,
    ].join(" ");

    expect(reported).not.toMatch(/already revoked|stale/);
  });
});
