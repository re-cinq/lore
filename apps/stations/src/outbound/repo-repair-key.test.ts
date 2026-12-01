import { describe, expect, it } from "vitest";
import { askRepairKey } from "./repo-ci-key.js";

const ENV = {
  LORE_API_URL: "http://lore-api.lore-api.svc:3000/",
  LORE_STATION_TOKEN: "station-token",
};

function lore(body: unknown, status = 200) {
  const asked: string[] = [];
  const fetchKey = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method} ${url}`);

    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;

  return { asked, fetchKey };
}

describe("askRepairKey", () => {
  it("asks lore-api as the repair and answers no key on an install in identity mode", async () => {
    const { asked, fetchKey } = lore({ token: "", ci_auth: "identity" });

    expect({
      key: await askRepairKey("acme/app", ENV, fetchKey),
      asked,
    }).toEqual({
      key: { ciAuth: "identity", token: null },
      asked: [
        "POST http://lore-api.lore-api.svc:3000/api/repos/acme/app/ci-token?purpose=repair",
      ],
    });
  });

  it("answers the repository's fresh key on an install in token mode", async () => {
    const { fetchKey } = lore(
      { token: "lore_repo_key", ci_auth: "token" },
      201,
    );

    expect(await askRepairKey("acme/app", ENV, fetchKey)).toEqual({
      ciAuth: "token",
      token: "lore_repo_key",
    });
  });

  it("refuses an answer in token mode that carries no key, and an answer lore-api gave with an error status", async () => {
    const keyless = lore({ token: "", ci_auth: "token" });
    const refused = lore({ error: "repo not onboarded" }, 404);

    await expect(
      askRepairKey("acme/app", ENV, keyless.fetchKey),
    ).rejects.toThrow("no key");
    await expect(
      askRepairKey("acme/app", ENV, refused.fetchKey),
    ).rejects.toThrow("lore-api answered 404");
  });
});
