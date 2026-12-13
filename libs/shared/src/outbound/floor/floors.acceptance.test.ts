import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { floorAt, knownFloors } from "./floors.js";

const ORIGINAL_ENV = { ...process.env };

describe("known floors lookup (FR8)", () => {
  beforeEach(() => {
    delete process.env.FLOOR_API_URL;
    delete process.env.FLOOR_SERVICE_TOKEN;
    delete process.env.LORE_FLOOR_PUBLIC_URL;
    delete process.env.LORE_FLOORS;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  it("returns an empty list and null from floorAt when no floor is configured", () => {
    expect(knownFloors()).toEqual([]);
    expect(floorAt("https://floor.example.com")).toBeNull();
  });

  it("returns an empty list when LORE_FLOOR_PUBLIC_URL is unset even when the floor API credentials are set", () => {
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";

    expect(knownFloors()).toEqual([]);
    expect(floorAt("http://floor.test")).toBeNull();
  });

  it("lists the configured floor by LORE_FLOOR_PUBLIC_URL and returns its client from floorAt while answering null for any other URL", () => {
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";
    process.env.LORE_FLOOR_PUBLIC_URL = "https://floor.example.com";

    const floors = knownFloors();
    const matched = floorAt("https://floor.example.com");

    expect({
      urls: floors.map((floor) => floor.publicUrl),
      listedClientMethod: typeof floors[0]?.client.runs.list,
      matchedClientMethod: typeof matched?.runs.list,
      otherFloor: floorAt("https://other-floor.example.com"),
    }).toEqual({
      urls: ["https://floor.example.com"],
      listedClientMethod: "function",
      matchedClientMethod: "function",
      otherFloor: null,
    });
  });

  it.each([
    ["the service token is missing", { FLOOR_API_URL: "http://floor.test" }],
    ["the floor API URL is missing", { FLOOR_SERVICE_TOKEN: "floor-secret" }],
  ])("knows no floor when LORE_FLOOR_PUBLIC_URL is set but %s", (_why, env) => {
    Object.assign(process.env, env);
    process.env.LORE_FLOOR_PUBLIC_URL = "https://floor.example.com";

    expect({
      floors: knownFloors(),
      matched: floorAt("https://floor.example.com"),
    }).toEqual({ floors: [], matched: null });
  });

  it.each([
    "",
    "https://floor.example.com.evil.test",
    "https://floor.example",
    "https://floor.example.com/../other",
    "http://floor.example.com",
    "HTTPS://FLOOR.EXAMPLE.COM",
  ])("answers null from floorAt for the lookalike URL %j", (url) => {
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";
    process.env.LORE_FLOOR_PUBLIC_URL = "https://floor.example.com";

    expect(floorAt(url)).toBeNull();
  });

  it("adds a second floor through LORE_FLOORS configuration alone and routes each public URL to its own floor API and service token", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);

        seen.push({ url, auth: headers.get("authorization") });

        if (!url.endsWith("/assembly-runs?open=true")) {
          return new Response(
            JSON.stringify({ title: "Not Found", status: 404 }),
            {
              status: 404,
            },
          );
        }

        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
        });
      },
    );
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";
    process.env.LORE_FLOOR_PUBLIC_URL = "https://floor.example.com";
    process.env.LORE_FLOORS = JSON.stringify([
      {
        publicUrl: "https://floor-eu.example.com",
        apiUrl: "http://floor-eu.test",
        serviceToken: "floor-eu-secret",
      },
    ]);

    await floorAt("https://floor.example.com")?.runs.list({ open: true });
    await floorAt("https://floor-eu.example.com")?.runs.list({ open: true });

    expect(knownFloors().map((floor) => floor.publicUrl)).toEqual([
      "https://floor.example.com",
      "https://floor-eu.example.com",
    ]);
    expect(floorAt("https://unknown-floor.example.com")).toBeNull();
    expect(seen).toEqual([
      {
        url: "http://floor.test/assembly-runs?open=true",
        auth: "Bearer floor-secret",
      },
      {
        url: "http://floor-eu.test/assembly-runs?open=true",
        auth: "Bearer floor-eu-secret",
      },
    ]);
  });

  it.each([
    [
      "an entry is missing serviceToken",
      JSON.stringify([
        {
          publicUrl: "https://floor-eu.example.com",
          apiUrl: "http://floor-eu.test",
        },
      ]),
      "LORE_FLOORS must be a JSON array of {publicUrl, apiUrl, serviceToken}",
    ],
    [
      "an entry has an empty publicUrl",
      JSON.stringify([
        {
          publicUrl: "",
          apiUrl: "http://floor-eu.test",
          serviceToken: "floor-eu-secret",
        },
      ]),
      "LORE_FLOORS must be a JSON array of {publicUrl, apiUrl, serviceToken}",
    ],
    [
      "the value is not an array",
      JSON.stringify({ publicUrl: "https://floor-eu.example.com" }),
      "LORE_FLOORS must be a JSON array of {publicUrl, apiUrl, serviceToken}",
    ],
    [
      "an entry duplicates LORE_FLOOR_PUBLIC_URL",
      JSON.stringify([
        {
          publicUrl: "https://floor.example.com",
          apiUrl: "http://floor-eu.test",
          serviceToken: "floor-eu-secret",
        },
      ]),
      "Known floors must have distinct publicUrl values",
    ],
  ])("refuses LORE_FLOORS when %s", (_why, raw, expectedMessage) => {
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-secret";
    process.env.LORE_FLOOR_PUBLIC_URL = "https://floor.example.com";
    process.env.LORE_FLOORS = raw;

    expect(() => knownFloors()).toThrow(expectedMessage);
  });
});
