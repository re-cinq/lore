import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../../../outbound/project-boot.js", () => ({ projectFor: vi.fn() }));

import { buildServer } from "../../../app/build-server.js";
import { projectFor } from "../../../outbound/project-boot.js";
import {
  useRateLimitSafeClock,
  makePool,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const url = "/api/repos/o/r/trace/tests-covering";

const post = (payload: unknown, headers: Record<string, string> = AUTH) =>
  buildServer(() => makePool() as never).inject({
    method: "POST",
    url,
    headers,
    payload: payload as never,
  });

function fakeTrace(...answers: unknown[][]) {
  const testsCovering = vi.fn();

  for (const tests of answers) {
    testsCovering.mockResolvedValueOnce(tests);
  }
  testsCovering.mockResolvedValue([]);

  vi.mocked(projectFor).mockResolvedValue({
    trace: { testsCovering },
  } as never);

  return testsCovering;
}

describe("POST /api/repos/:owner/:repo/trace/tests-covering", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the deduplicated test files covering every changed file", async () => {
    fakeTrace(
      [
        { testFile: "b.test.ts", origin: "main", ranges: [] },
        { testFile: "a.test.ts", origin: "main", ranges: [] },
      ],
      [{ testFile: "a.test.ts", origin: "main", ranges: [] }],
    );

    const res = await post({
      changes: [
        { path: "src/a.ts", ranges: [[1, 3]] },
        { path: "src/b.ts", ranges: [] },
      ],
    });

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ tests: ["a.test.ts", "b.test.ts"] });
  });

  it("passes each change's ranges and the branch to testsCovering", async () => {
    const testsCovering = fakeTrace();

    await post({
      branch: "feat/x",
      changes: [
        { path: "src/a.ts", ranges: [[1, 3]] },
        { path: "src/b.ts", ranges: [] },
      ],
    });

    expect(testsCovering.mock.calls).toEqual([
      [{ file: "src/a.ts", ranges: [[1, 3]] }, "feat/x"],
      [{ file: "src/b.ts" }, "feat/x"],
    ]);
  });

  it("answers 400 when changes is empty or holds more than 500 entries", async () => {
    const testsCovering = fakeTrace();
    const tooMany = Array.from({ length: 501 }, (_, index) => ({
      path: `src/f${index}.ts`,
      ranges: [],
    }));

    const statusCodes = [
      (await post({ changes: [] })).statusCode,
      (await post({ changes: tooMany })).statusCode,
    ];

    expect(statusCodes).toEqual([400, 400]);
    expect(testsCovering).not.toHaveBeenCalled();
  });

  it("answers 400 when a change, its ranges or the branch break the limits", async () => {
    const testsCovering = fakeTrace();
    const manyRanges = Array.from({ length: 201 }, () => [1, 2]);
    const change = (fields: object) => ({
      changes: [{ path: "src/a.ts", ranges: [], ...fields }],
    });

    const statusCodes = [
      (await post(change({ path: "" }))).statusCode,
      (await post(change({ path: "a".repeat(1025) }))).statusCode,
      (await post(change({ ranges: manyRanges }))).statusCode,
      (await post(change({ ranges: [[0, 2]] }))).statusCode,
      (await post({ changes: [{ path: "src/a.ts" }] })).statusCode,
      (await post({ ...change({}), branch: "b".repeat(256) })).statusCode,
    ];

    expect(statusCodes).toEqual([400, 400, 400, 400, 400, 400]);
    expect(testsCovering).not.toHaveBeenCalled();
  });

  it("answers 401 without a bearer token", async () => {
    const testsCovering = fakeTrace();
    const res = await post({ changes: [{ path: "src/a.ts", ranges: [] }] }, {});

    expect(res.statusCode).toBe(401);
    expect(testsCovering).not.toHaveBeenCalled();
  });
});
