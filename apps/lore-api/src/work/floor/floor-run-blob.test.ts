import { describe, expect, it } from "vitest";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FLOOR_RUN, FLOOR_VISIT } from "./floor-run.fixtures.js";
import { MAX_BLOB_BYTES, runBlob, runBlobBytes } from "./floor-run-blob.js";

const HELD = `sha256-${"a".repeat(64)}`;
const OTHER = `sha256-${"b".repeat(64)}`;
const MARKDOWN = "# Fix login (#412)\n\nThe form posts twice.\n";

function floorHolding(visitOver: Partial<typeof FLOOR_VISIT> = {}) {
  const visit = { ...FLOOR_VISIT, ...visitOver };

  return recordedFloor((request: FloorRequest) => {
    const answers: Record<string, unknown> = {
      "/assembly-runs/run-1": { run: FLOOR_RUN, bag: {} },
      "/station-runs?run=run-1": { items: [visit] },
      [`/blobs/${HELD}`]: new Response(MARKDOWN, {
        headers: { "content-type": "text/markdown" },
      }),
      [`/blobs/${OTHER}`]: new Response("not this run's"),
    };

    return answers[request.path];
  }).floor;
}

const handedIssue = {
  brief: { needs: { issue: HELD, pr_url: "https://x/pull/1" }, iteration: 1 },
};

function floorWithBlob(stored: Response) {
  return recordedFloor((request: FloorRequest) => {
    const answers: Record<string, unknown> = {
      "/assembly-runs/run-1": { run: FLOOR_RUN, bag: {} },
      "/station-runs?run=run-1": {
        items: [{ ...FLOOR_VISIT, ...handedIssue }],
      },
      [`/blobs/${HELD}`]: stored,
    };

    return answers[request.path];
  }).floor;
}

const untyped = (body: BodyInit) =>
  new Response(body, {
    headers: { "content-type": "application/octet-stream" },
  });

describe("runBlob", () => {
  it("answers the markdown a visit was handed as its issue need", async () => {
    expect(await runBlob(floorHolding(handedIssue), "run-1", HELD)).toEqual({
      hash: HELD,
      contentType: "text/markdown",
      size: MARKDOWN.length,
      text: MARKDOWN,
      truncated: false,
    });
  });

  it("answers a blob a visit reported as produced", async () => {
    const produced = {
      report: { outcome: "success", produced: { out: HELD } },
    };

    expect(await runBlob(floorHolding(produced), "run-1", HELD)).toMatchObject({
      hash: HELD,
      text: MARKDOWN,
    });
  });

  it("answers a blob the run was started with", async () => {
    const startedWith = recordedFloor((request: FloorRequest) => {
      const answers: Record<string, unknown> = {
        "/assembly-runs/run-1": {
          run: {
            ...FLOOR_RUN,
            startItems: { issue: { kind: "file", ref: HELD, by: "lore" } },
          },
          bag: {},
        },
        "/station-runs?run=run-1": { items: [] },
        [`/blobs/${HELD}`]: new Response(MARKDOWN, {
          headers: { "content-type": "text/markdown" },
        }),
      };

      return answers[request.path];
    }).floor;

    expect(await runBlob(startedWith, "run-1", HELD)).toMatchObject({
      text: MARKDOWN,
    });
  });

  it("answers null for a blob no visit of the run references, though the floor holds it", async () => {
    expect(await runBlob(floorHolding(handedIssue), "run-1", OTHER)).toBeNull();
  });

  it("answers null for a run the floor does not have", async () => {
    expect(await runBlob(floorHolding(handedIssue), "run-9", HELD)).toBeNull();
  });

  it("answers no text for a binary blob", async () => {
    const binary = floorWithBlob(
      new Response(new Uint8Array([137, 80, 78, 71]), {
        headers: { "content-type": "image/png" },
      }),
    );

    expect(await runBlob(binary, "run-1", HELD)).toEqual({
      hash: HELD,
      contentType: "image/png",
      size: 4,
      text: null,
      truncated: false,
    });
  });

  it("shows the markdown a station stored as application/octet-stream as text", async () => {
    const blob = await runBlob(floorWithBlob(untyped(MARKDOWN)), "run-1", HELD);

    expect(blob).toMatchObject({
      contentType: "application/octet-stream",
      text: MARKDOWN,
    });
  });

  it("answers no text for application/octet-stream bytes that hold a NUL", async () => {
    const bytes = new Uint8Array([104, 105, 0, 1]);
    const blob = await runBlob(floorWithBlob(untyped(bytes)), "run-1", HELD);

    expect(blob?.text).toBeNull();
  });

  it("answers no text for application/octet-stream bytes 0x80 0x81, which are not UTF-8", async () => {
    const bytes = new Uint8Array([0x80, 0x81]);
    const blob = await runBlob(floorWithBlob(untyped(bytes)), "run-1", HELD);

    expect(blob?.text).toBeNull();
  });

  it("answers no text for an application/octet-stream blob that ends mid-character", async () => {
    const bytes = new Uint8Array([104, 0xe2, 0x82]);
    const blob = await runBlob(floorWithBlob(untyped(bytes)), "run-1", HELD);

    expect(blob?.text).toBeNull();
  });

  it("cuts an application/octet-stream UTF-8 blob over one mebibyte and says so", async () => {
    const big = "x".repeat(1_048_576 + 10);
    const blob = await runBlob(floorWithBlob(untyped(big)), "run-1", HELD);

    expect({ length: blob?.text?.length, truncated: blob?.truncated }).toEqual({
      length: 1_048_576,
      truncated: true,
    });
  });

  it("cuts a text blob over one mebibyte and says so", async () => {
    const big = "x".repeat(1_048_576 + 10);
    const floor = floorWithBlob(
      new Response(big, { headers: { "content-type": "text/plain" } }),
    );
    const blob = await runBlob(floor, "run-1", HELD);

    expect({ length: blob?.text?.length, truncated: blob?.truncated }).toEqual({
      length: 1_048_576,
      truncated: true,
    });
  });
});

const BINARY = new Uint8Array([0x00, 0xff, 0x10, 0x80]);

function floorOfBytes(
  stored: Response,
  over: { visits?: unknown[]; bag?: Record<string, unknown> } = {},
) {
  return recordedFloor((request: FloorRequest) => {
    const answers: Record<string, unknown> = {
      "/assembly-runs/run-1": { run: FLOOR_RUN, bag: over.bag ?? {} },
      "/station-runs?run=run-1": { items: over.visits ?? [] },
      [`/blobs/${HELD}`]: stored,
    };

    return answers[request.path];
  });
}

const producedHeld = [
  {
    ...FLOOR_VISIT,
    report: { outcome: "success", produced: { out: HELD } },
  },
];

describe("runBlobBytes", () => {
  it("answers the bytes 0x00 0xff 0x10 0x80 a visit produced as base64 AP8QgA==", async () => {
    const { floor } = floorOfBytes(untyped(BINARY), { visits: producedHeld });

    expect(await runBlobBytes(floor, "run-1", HELD)).toEqual({
      hash: HELD,
      mime: "application/octet-stream",
      size: 4,
      base64: "AP8QgA==",
    });
  });

  it("answers a blob only a bag item of kind file refers to", async () => {
    const { floor } = floorOfBytes(untyped(BINARY), {
      bag: { report: { kind: "file", ref: HELD, by: "lore" } },
    });

    expect(await runBlobBytes(floor, "run-1", HELD)).toMatchObject({
      hash: HELD,
      base64: "AP8QgA==",
    });
  });

  it("answers null for a hash the run does not refer to, without reading the blob", async () => {
    const { floor, requests } = floorOfBytes(untyped(BINARY), {
      visits: producedHeld,
    });
    const blob = await runBlobBytes(floor, "run-1", OTHER);

    expect({
      blob,
      blobReads: requests.filter((request) =>
        request.path.startsWith("/blobs/"),
      ),
    }).toEqual({ blob: null, blobReads: [] });
  });

  it("answers null for a run the floor does not hold", async () => {
    const { floor } = floorOfBytes(untyped(BINARY), { visits: producedHeld });

    expect(await runBlobBytes(floor, "run-9", HELD)).toBeNull();
  });

  it("answers too_large for a referenced blob of MAX_BLOB_BYTES + 1 bytes", async () => {
    const { floor } = floorOfBytes(
      untyped(new Uint8Array(MAX_BLOB_BYTES + 1)),
      {
        visits: producedHeld,
      },
    );

    expect(await runBlobBytes(floor, "run-1", HELD)).toBe("too_large");
  });
});
