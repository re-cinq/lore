import { describe, it, expect } from "vitest";
import { mintRepoCiKey } from "./repo-ci-key.js";

const ENV = {
  LORE_API_URL: "http://lore-api.lore-api.svc:3000/",
  LORE_STATION_TOKEN: "station-token",
};

function answering(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 201,
    })) as unknown as typeof fetch;
}

describe("mintRepoCiKey refuses an answer that is not a CI key (FR-448)", () => {
  it("throws when lore-api answers without a ci_auth, so no LORE_CI_AUTH is written from it", async () => {
    await expect(
      mintRepoCiKey("acme/app", ENV, answering({ token: "lore_repo_key" })),
    ).rejects.toThrow();
  });

  it("throws when lore-api answers a ci_auth other than identity or token", async () => {
    await expect(
      mintRepoCiKey(
        "acme/app",
        ENV,
        answering({ token: "lore_repo_key", ci_auth: "bogus" }),
      ),
    ).rejects.toThrow();
  });

  it("throws when lore-api answers without a token", async () => {
    await expect(
      mintRepoCiKey("acme/app", ENV, answering({ ci_auth: "identity" })),
    ).rejects.toThrow();
  });

  it("throws when lore-api answers a workflow_moved that is not a boolean, so no workflow form is chosen from it", async () => {
    await expect(
      mintRepoCiKey(
        "acme/app",
        ENV,
        answering({
          token: "lore_repo_key",
          ci_auth: "identity",
          workflow_moved: "true",
        }),
      ),
    ).rejects.toThrow();
  });
});
