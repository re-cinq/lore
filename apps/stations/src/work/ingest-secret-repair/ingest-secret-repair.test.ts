import { describe, expect, it } from "vitest";
import { ingestSecretRepair } from "./ingest-secret-repair.js";

type Install = "token" | "identity";

function sceneOn(
  install: Install,
  failuresByRepo: Record<string, string[]> = {},
) {
  const logged: string[] = [];
  const configured: string[] = [];
  const deps = {
    repos: () => Promise.resolve(["o/a", "o/b"]),
    configure: (repo: string) => {
      configured.push(repo);
      const failures = failuresByRepo[repo] ?? [];

      return Promise.resolve({
        failures,
        keyWritten: install === "token" && failures.length === 0,
      });
    },
    log: (line: string) => logged.push(line),
  };

  return { deps, logged, configured };
}

function scene(failuresByRepo: Record<string, string[]> = {}) {
  return sceneOn("token", failuresByRepo);
}

describe("ingestSecretRepair", () => {
  it("configures every onboarded repo and reports all repaired when none fails", async () => {
    const { deps, configured } = scene();

    const summary = await ingestSecretRepair(deps);

    expect({ configured, summary }).toEqual({
      configured: ["o/a", "o/b"],
      summary: "ingest secret repair: 2 repaired, 0 failed",
    });
  });

  it("logs a repo's failures and still repairs the repo after it", async () => {
    const { deps, configured, logged } = scene({
      "o/a": ["the `LORE_INGEST_TOKEN` repo secret could not be set: 403"],
    });

    const summary = await ingestSecretRepair(deps);

    expect({ configured, summary, logged }).toEqual({
      configured: ["o/a", "o/b"],
      summary: "ingest secret repair: 1 repaired, 1 failed",
      logged: [
        "o/a: the `LORE_INGEST_TOKEN` repo secret could not be set: 403",
      ],
    });
  });

  it("counts a repo whose configure call throws as failed and goes on", async () => {
    const { deps, logged } = scene();
    const throwing = {
      ...deps,
      configure: (repo: string) =>
        repo === "o/a"
          ? Promise.reject(new Error("no installation"))
          : Promise.resolve({ failures: [], keyWritten: true }),
    };

    const summary = await ingestSecretRepair(throwing);

    expect({ summary, logged }).toEqual({
      summary: "ingest secret repair: 1 repaired, 1 failed",
      logged: ["o/a: no installation"],
    });
  });

  it("says no key was written, and why, on an install that uses GitHub identity tokens", async () => {
    const { deps, logged } = sceneOn("identity");

    const summary = await ingestSecretRepair(deps);

    expect({ summary, logged }).toEqual({
      summary:
        "ingest secret repair: 2 repositories had LORE_INGEST_URL set, their CI authentication left as it is: this install uses GitHub identity tokens, so no key is written; workflows move through the reconciliation job; 0 failed",
      logged: [
        "o/a: LORE_INGEST_URL set, no key written",
        "o/b: LORE_INGEST_URL set, no key written",
      ],
    });
  });

  it("reports a repaired repository beside one that only had LORE_INGEST_URL set", async () => {
    const { deps, logged } = sceneOn("identity");
    const mixed = {
      ...deps,
      configure: (repo: string) =>
        Promise.resolve({ failures: [], keyWritten: repo === "o/a" }),
    };

    expect({ summary: await ingestSecretRepair(mixed), logged }).toEqual({
      summary:
        "ingest secret repair: 1 repository had LORE_INGEST_URL set, its CI authentication left as it is: this install uses GitHub identity tokens, so no key is written; workflows move through the reconciliation job; 1 repaired, 0 failed",
      logged: ["o/b: LORE_INGEST_URL set, no key written"],
    });
  });

  it("counts one repository in the singular and a failed one beside it on an identity install", async () => {
    const { deps } = sceneOn("identity", {
      "o/a": ["the `LORE_INGEST_URL` repo variable could not be set: 403"],
    });

    expect(await ingestSecretRepair(deps)).toBe(
      "ingest secret repair: 1 repository had LORE_INGEST_URL set, its CI authentication left as it is: this install uses GitHub identity tokens, so no key is written; workflows move through the reconciliation job; 1 failed",
    );
  });
});
