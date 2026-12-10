import Hapi from "@hapi/hapi";
import { describe, expect, it } from "vitest";
import { runBlobBytesRoute, type RunBlobBytesOf } from "./run-blob-bytes.js";

const HASH = `sha256-${"a".repeat(64)}`;
const BYTES = {
  hash: HASH,
  mime: "application/octet-stream",
  size: 4,
  base64: "AP8QgA==",
} as const;

function serve(bytesOf: RunBlobBytesOf) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(runBlobBytesRoute(bytesOf));

  return server;
}

describe("GET /api/assembly-runs/{id}/blobs/{hash}/bytes", () => {
  it("answers the bytes run-1 holds under the hash as base64", async () => {
    const asked: unknown[] = [];
    const server = serve(async (...args) => {
      asked.push(args);

      return BYTES;
    });
    const res = await server.inject(
      `/api/assembly-runs/run-1/blobs/${HASH}/bytes`,
    );

    expect({ status: res.statusCode, body: res.result, asked }).toEqual({
      status: 200,
      body: BYTES,
      asked: [["run-1", HASH]],
    });
  });

  it("answers 404 for a blob the run does not reference", async () => {
    const res = await serve(async () => null).inject(
      `/api/assembly-runs/run-1/blobs/${HASH}/bytes`,
    );

    expect(res.statusCode).toBe(404);
  });

  it("answers 413 for a blob above the size limit", async () => {
    const res = await serve(async () => "too_large").inject(
      `/api/assembly-runs/run-1/blobs/${HASH}/bytes`,
    );

    expect(res.statusCode).toBe(413);
  });

  it("answers 400 for the hash sha256-nothex without asking", async () => {
    const asked: unknown[] = [];
    const res = await serve(async (...args) => {
      asked.push(args);

      return BYTES;
    }).inject("/api/assembly-runs/run-1/blobs/sha256-nothex/bytes");

    expect({ status: res.statusCode, asked }).toEqual({
      status: 400,
      asked: [],
    });
  });
});
