import { describe, it, expect } from "vitest";
import { mintRepoCiKey } from "./repo-ci-key.js";

const ENV = {
  LORE_API_URL: "http://lore-api.lore-api.svc:3000/",
  LORE_STATION_TOKEN: "station-token",
  LORE_INGEST_TOKEN: "floor-token",
};

function lore(status = 201) {
  const asked: { url: string; method?: string; authorization?: string }[] = [];
  const fetchKey = (async (url: string, init?: RequestInit) => {
    asked.push({
      url,
      method: init?.method,
      authorization: (init?.headers as Record<string, string>).authorization,
    });

    return new Response(
      JSON.stringify({ token: "lore_repo_key", ci_auth: "identity" }),
      {
        status,
      },
    );
  }) as unknown as typeof fetch;

  return { asked, fetchKey };
}

describe("mintRepoCiKey", () => {
  it("asks lore-api for the repository's CI key with the stations token and answers the key", async () => {
    const { asked, fetchKey } = lore();

    expect({
      key: await mintRepoCiKey("acme/app", ENV, fetchKey),
      asked,
    }).toEqual({
      key: { token: "lore_repo_key", ciAuth: "identity" },
      asked: [
        {
          url: "http://lore-api.lore-api.svc:3000/api/repos/acme/app/ci-token",
          method: "POST",
          authorization: "Bearer station-token",
        },
      ],
    });
  });

  it("throws, naming the status, when lore-api refuses the key", async () => {
    await expect(
      mintRepoCiKey("acme/app", ENV, lore(403).fetchKey),
    ).rejects.toThrow("lore-api answered 403");
  });

  it("throws before asking when lore-api's address is not set", async () => {
    const { asked, fetchKey } = lore();

    await expect(
      mintRepoCiKey("acme/app", { LORE_STATION_TOKEN: "t" }, fetchKey),
    ).rejects.toThrow("LORE_API_URL is not set");
    expect(asked).toEqual([]);
  });

  it("falls back to LORE_INGEST_TOKEN when LORE_STATION_TOKEN is not set", async () => {
    const { asked, fetchKey } = lore();

    await mintRepoCiKey(
      "acme/app",
      { LORE_API_URL: ENV.LORE_API_URL, LORE_INGEST_TOKEN: "floor-token" },
      fetchKey,
    );

    expect(asked.map((call) => call.authorization)).toEqual([
      "Bearer floor-token",
    ]);
  });

  it("throws before asking when neither LORE_STATION_TOKEN nor LORE_INGEST_TOKEN is set", async () => {
    const { asked, fetchKey } = lore();

    await expect(
      mintRepoCiKey("acme/app", { LORE_API_URL: ENV.LORE_API_URL }, fetchKey),
    ).rejects.toThrow("LORE_STATION_TOKEN is not set");
    expect(asked).toEqual([]);
  });
});
