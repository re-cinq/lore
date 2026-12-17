import { describe, expect, it } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import {
  deleteRepoSecret,
  listRepoSecrets,
  setRepoSecret,
  type FloorSecretCluster,
  type RepoSecretsFloor,
} from "./repo-secrets.js";

const noRecord = {
  write: () => Promise.reject(new Error("the database is away")),
};

const SECRET = "agent-secrets-acme-shop-c566806a55dcd4dd";
const ANA = { login: "ana" };

const cluster = (
  over: Partial<FloorSecretCluster> = {},
): FloorSecretCluster => ({
  clusterId: "east",
  ready: true,
  keys: [],
  pending: [],
  failed: [],
  ...over,
});

function scene(clusters: FloorSecretCluster[] = [cluster()]) {
  const asked: string[] = [];
  const floor: RepoSecretsFloor = {
    view: async (repo) => ({ repo, secret: SECRET, clusters }),
    setKey: async (repo, key, value) => {
      asked.push(`set ${repo} ${key} ${value}`);

      return { secret: SECRET, skipped: ["west"] };
    },
    deleteKey: async (repo, key) => {
      asked.push(`delete ${repo} ${key}`);

      return { secret: SECRET, skipped: [] };
    },
  };
  const audit = new InMemoryAudit();

  return { deps: { floor, audit }, asked, audit };
}

describe("listRepoSecrets", () => {
  it("asks the floor for the repository under its git host and answers the Secret's name", async () => {
    const { deps } = scene();
    const listed = await listRepoSecrets(deps, "Acme/Shop");

    expect(listed).toEqual({ secret_name: SECRET, available: true, keys: [] });
  });

  it("lists each key once, sorted, as set when every cluster holds it", async () => {
    const { deps } = scene([
      cluster({ keys: ["npm-token", "license-key"] }),
      cluster({ clusterId: "west", keys: ["npm-token"] }),
    ]);
    const { keys } = await listRepoSecrets(deps, "acme/shop");

    expect(keys).toEqual([
      { key: "license-key", state: "set", error: null },
      { key: "npm-token", state: "set", error: null },
    ]);
  });

  it("shows a key on its way to a cluster as setting, and one being removed as removing", async () => {
    const { deps } = scene([
      cluster({
        keys: ["old-key"],
        pending: [
          { key: "npm-token", action: "set" },
          { key: "old-key", action: "delete" },
        ],
      }),
    ]);
    const { keys } = await listRepoSecrets(deps, "acme/shop");

    expect(keys).toEqual([
      { key: "npm-token", state: "setting", error: null },
      { key: "old-key", state: "removing", error: null },
    ]);
  });

  it("shows a key one cluster could not take as failed with that cluster's reason, though another holds it", async () => {
    const { deps } = scene([
      cluster({ keys: ["npm-token"] }),
      cluster({
        clusterId: "west",
        failed: [
          { key: "npm-token", action: "set", error: "set the secret again" },
        ],
      }),
    ]);
    const { keys } = await listRepoSecrets(deps, "acme/shop");

    expect(keys).toEqual([
      {
        key: "npm-token",
        state: "failed",
        error: "west: set the secret again",
      },
    ]);
  });

  it("says no secret can be set when no cluster is ready to take one", async () => {
    const { deps } = scene([cluster({ ready: false })]);
    const { available } = await listRepoSecrets(deps, "acme/shop");

    expect(available).toBe(false);
  });
});

describe("setRepoSecret", () => {
  it("hands the floor the key and the value, and answers the clusters it skipped", async () => {
    const { deps, asked } = scene();
    const done = await setRepoSecret(deps, "acme/shop", ANA, {
      key: "npm-token",
      value: "npm_s3cret",
    });

    expect({ done, asked }).toEqual({
      done: { skipped_clusters: ["west"] },
      asked: ["set github.com/acme/shop npm-token npm_s3cret"],
    });
  });

  it("records who set which key, and nothing of the value", async () => {
    const { deps, audit } = scene();

    await setRepoSecret(deps, "acme/shop", ANA, {
      key: "npm-token",
      value: "npm_s3cret",
    });

    expect(audit.entries).toEqual([
      {
        event_type: "repo_secret_set",
        repo: "acme/shop",
        actor: "ana",
        payload: { key: "npm-token", secret_name: SECRET },
      },
    ]);
  });

  it("answers the set the floor took when its record cannot be written", async () => {
    const { deps } = scene();
    const answered = await setRepoSecret(
      { ...deps, audit: noRecord },
      "acme/shop",
      ANA,
      { key: "npm-token", value: "x" },
    );

    expect(answered).toEqual({ skipped_clusters: ["west"] });
  });

  it("records nothing when the floor refuses the set", async () => {
    const { deps, audit } = scene();

    deps.floor.setKey = () => Promise.reject(new Error("no cluster is ready"));
    await setRepoSecret(deps, "acme/shop", ANA, {
      key: "npm-token",
      value: "x",
    }).catch(() => undefined);

    expect(audit.entries).toEqual([]);
  });
});

describe("deleteRepoSecret", () => {
  it("asks the floor to remove the key and records who asked", async () => {
    const { deps, asked, audit } = scene();

    await deleteRepoSecret(deps, "acme/shop", null, "npm-token");

    expect({ asked, audit: audit.entries }).toEqual({
      asked: ["delete github.com/acme/shop npm-token"],
      audit: [
        {
          event_type: "repo_secret_deleted",
          repo: "acme/shop",
          actor: null,
          payload: { key: "npm-token", secret_name: SECRET },
        },
      ],
    });
  });

  it("answers the removal the floor took when its record cannot be written", async () => {
    const { deps } = scene();
    const answered = await deleteRepoSecret(
      { ...deps, audit: noRecord },
      "acme/shop",
      ANA,
      "npm-token",
    );

    expect(answered).toEqual({ skipped_clusters: [] });
  });
});
