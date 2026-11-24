import { describe, it, expect, beforeEach } from "vitest";
import Hapi from "@hapi/hapi";
import Boom from "@hapi/boom";
import { stationsRoute } from "./stations.js";
import type { StationRegistry } from "../../domain/station.js";

const TOKEN = "tok-1";
const auth = { authorization: `Bearer ${TOKEN}` };

let registry: StationRegistry;
let app: Hapi.Server;

function run(name: string): Promise<Hapi.ServerInjectResponse> {
  return app.inject({
    method: "POST",
    url: `/api/stations/${name}`,
    headers: auth,
  });
}

beforeEach(() => {
  registry = new Map([
    ["memory-ttl", async () => "Cleaned up 3 expired memories"],
  ]);
  app = Hapi.server({ port: 0 });
  app.route(stationsRoute({ registry: () => registry, bearerToken: TOKEN }));
});

describe("POST /api/stations/{name}", () => {
  it("runs the named station and returns the summary it reported", async () => {
    const res = await run("memory-ttl");

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({
      job: "memory-ttl",
      summary: "Cleaned up 3 expired memories",
    });
  });

  it("refuses a name no station answers to, rather than 500-ing on undefined", async () => {
    const res = await run("not-a-station");

    expect(res.statusCode).toBe(404);
    expect((res.result as { error: string }).error).toMatch(/not-a-station/);
  });

  it("refuses a caller with no bearer token", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/stations/memory-ttl",
    });

    expect(res.statusCode).toBe(401);
  });

  it("runs no station for a caller with a made-up bearer token", async () => {
    let ran = 0;

    registry = new Map([
      [
        "memory-ttl",
        async () => {
          ran += 1;

          return "ran";
        },
      ],
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/api/stations/memory-ttl",
      headers: { authorization: "Bearer made-up" },
      payload: { repo: "re-cinq/lore" },
    });

    expect({ status: res.statusCode, ran }).toEqual({ status: 401, ran: 0 });
  });

  it("refuses a second concurrent run of the same station", async () => {
    let release: () => void = () => {};

    registry = new Map([
      [
        "slow",
        () =>
          new Promise<string>((resolve) => {
            release = () => resolve("done");
          }),
      ],
    ]);

    const inFlight = run("slow");
    const second = await run("slow");

    release();
    await inFlight;

    expect(second.statusCode).toBe(409);
    expect((second.result as { error: string }).error).toMatch(
      /already running/,
    );
  });

  it("frees the latch after a run so the next tick is not locked out forever", async () => {
    await run("memory-ttl");

    expect((await run("memory-ttl")).statusCode).toBe(200);
  });

  it("frees the latch after a FAILED run, so one error does not wedge the station", async () => {
    registry = new Map([
      [
        "boom",
        async () => {
          throw new Error("nope");
        },
      ],
    ]);

    expect((await run("boom")).statusCode).toBe(500);
    expect((await run("boom")).statusCode).toBe(500);
  });

  it("includes the station name as 'job' in the 200 body, so a courier or operator can confirm which station ran", async () => {
    const res = await run("memory-ttl");

    expect({ status: res.statusCode, body: res.result }).toMatchObject({
      status: 200,
      body: { job: "memory-ttl", summary: "Cleaned up 3 expired memories" },
    });
  });

  it("does not expose the job's failure reason in the response body — a Boom error from a station must not reach the courier", async () => {
    registry = new Map([
      [
        "db-job",
        async () => {
          throw new Boom.Boom(
            "postgresql://user:secret@db.internal:5432/lore",
            { statusCode: 503 },
          );
        },
      ],
    ]);

    const res = await run("db-job");

    expect({
      status: res.statusCode,
      bodyContainsSecret: JSON.stringify(res.result ?? {}).includes("secret"),
    }).toEqual({ status: 500, bodyContainsSecret: false });
  });

  it("hands the JSON body {repo: re-cinq/lore, weeks: 8} to the station as its params", async () => {
    const seen: unknown[] = [];

    registry = new Map([
      [
        "changelog-tick",
        async (params) => {
          seen.push(params);

          return "started";
        },
      ],
    ]);
    await app.inject({
      method: "POST",
      url: "/api/stations/changelog-tick",
      headers: auth,
      payload: { repo: "re-cinq/lore", weeks: 8 },
    });

    expect(seen).toEqual([{ repo: "re-cinq/lore", weeks: 8 }]);
  });

  it("hands empty params to the station when the request has no body", async () => {
    const seen: unknown[] = [];

    registry = new Map([
      [
        "memory-ttl",
        async (params) => {
          seen.push(params);

          return "ok";
        },
      ],
    ]);
    await run("memory-ttl");

    expect(seen).toEqual([{}]);
  });
});
