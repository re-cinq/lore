import { inspect } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LoreClient } from "./lore-client.js";
import { LoreError } from "./lore-error.js";
import {
  startStubLore,
  type StubAnswer,
  type StubLore,
} from "./stub-lore.fixtures.js";

const TOKEN = "lore_tok_secret_9f2c";

async function rejectionOf(promise: Promise<unknown>): Promise<LoreError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LoreError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected the call to reject");
}

const fields = ({ code, status, reason, retryAfterSeconds }: LoreError) => ({
  code,
  status,
  reason,
  retryAfterSeconds,
});

const REFUSALS: [string, StubAnswer, Partial<LoreError>][] = [
  [
    "unauthorized for 401",
    { status: 401, body: { error: "missing bearer token" } },
    { code: "unauthorized", status: 401 },
  ],
  [
    "too_large for 413",
    { status: 413, body: { error: "blob over 8 MiB" } },
    { code: "too_large", status: 413, reason: "blob over 8 MiB" },
  ],
  [
    "insufficient_scope for a 403 of scope",
    { status: 403, body: { error: "insufficient scope" } },
    { code: "insufficient_scope", status: 403 },
  ],
  [
    "not_found for 404",
    { status: 404, body: { error: "not found", code: "repo_not_onboarded" } },
    { code: "not_found", status: 404 },
  ],
  [
    "not_implemented for 501",
    { status: 501, body: { error: "not implemented" } },
    { code: "not_implemented", status: 501 },
  ],
  [
    "no_floor for a 503 of no_floor",
    { status: 503, body: { error: "no_floor" } },
    { code: "no_floor", status: 503 },
  ],
  [
    "unavailable and no reason for a 502 whose body is not JSON",
    { status: 502, raw: "<html>Bad Gateway</html>" },
    { code: "unavailable", status: 502, reason: undefined },
  ],
];

describe("LoreClient refusals", () => {
  let stub: StubLore;
  let lore: LoreClient;

  beforeAll(async () => {
    stub = await startStubLore();
    lore = new LoreClient({ url: stub.url, token: TOKEN });
  });
  beforeEach(() => {
    stub.received.length = 0;
  });
  afterAll(() => stub.close());

  const refused = async (answer: StubAnswer) => {
    stub.answer(answer);

    return fields(
      await rejectionOf(lore.project("acme/payments").loops.list()),
    );
  };

  it.each(REFUSALS)("rejects with %s", async (_name, answer, expected) => {
    expect(await refused(answer)).toMatchObject(expected);
  });

  it("rejects a 429 with rate_limited and the 60 seconds Retry-After names", async () => {
    expect(
      await refused({
        status: 429,
        body: { error: "rate limited" },
        headers: { "retry-after": "60" },
      }),
    ).toEqual({
      code: "rate_limited",
      status: 429,
      reason: "rate limited",
      retryAfterSeconds: 60,
    });
  });

  it("sends a refused request once and never again", async () => {
    await refused({ status: 503, body: { error: "github_unavailable" } });

    expect(stub.received.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "GET", url: "/api/repos/acme/payments/loops" },
    ]);
  });

  it("rejects with bad_response naming the field when a loop's key is not a loop kind", async () => {
    stub.answer({ status: 200, body: { loops: [{ key: "nightly" }] } });

    const error = await rejectionOf(lore.project("acme/payments").loops.list());

    expect([error.code, error.message]).toEqual([
      "bad_response",
      expect.stringMatching(
        /^GET \/api\/repos\/\{owner\}\/\{repo\}\/loops answered 200 with a body that does not match its schema at loops\.0/,
      ),
    ]);
  });

  it("rejects with bad_response at the root when a 200 body is not JSON", async () => {
    stub.answer({ status: 200, raw: "<html>ok</html>" });

    const error = await rejectionOf(lore.project("acme/payments").loops.list());

    expect([error.code, error.message]).toEqual([
      "bad_response",
      expect.stringMatching(/does not match its schema at the root: /),
    ]);
  });

  it("rejects with bad_response for a 2xx status the route's contract does not name", async () => {
    stub.answer({ status: 204 });

    const error = await rejectionOf(lore.project("acme/payments").loops.list());

    expect(fields(error)).toEqual({
      code: "bad_response",
      status: 204,
      reason: undefined,
      retryAfterSeconds: undefined,
    });
  });

  it.each([
    ["off", "context_builder_off"],
    ["failed", "context_builder_failed"],
  ])(
    "rejects context.build with %s's code when the builder answered %s",
    async (builder, code) => {
      stub.answer({
        status: 200,
        body: { text: "from the template assembly", builder },
      });

      const error = await rejectionOf(
        lore.project("acme/payments").context.build({ query: "retries?" }),
      );

      expect(error.code).toBe(code);
    },
  );

  it("keeps the token out of every message and out of the inspected client", async () => {
    stub.answer({ status: 403, body: { error: "insufficient scope" } });
    const error = await rejectionOf(
      lore.project("acme/payments").loops.enable("merge"),
    );

    expect(
      [
        error.message,
        JSON.stringify(error),
        inspect(error),
        inspect(lore, { depth: 5 }),
      ].filter((text) => text.includes(TOKEN)),
    ).toEqual([]);
  });
});

describe("LoreClient without an answer", () => {
  it("rejects with unreachable, naming the route and the address, when nothing listens", async () => {
    const stub = await startStubLore();
    const url = stub.url;

    await stub.close();
    const error = await rejectionOf(
      new LoreClient({ url, token: TOKEN }).runs.get("run-1"),
    );

    expect(fields(error)).toEqual({
      code: "unreachable",
      status: undefined,
      reason: undefined,
      retryAfterSeconds: undefined,
    });
    expect(error.message).toBe(
      `GET /api/assembly-runs/{id}: Lore did not answer at ${url} within 30000 ms`,
    );
  });

  it("rejects with unreachable when the body stops arriving before timeoutMs passes", async () => {
    const stub = await startStubLore();

    stub.answer({ status: 200, stalls: true });
    const error = await rejectionOf(
      new LoreClient({ url: stub.url, token: TOKEN, timeoutMs: 50 }).runs.get(
        "run-1",
      ),
    );

    await stub.close();

    expect([error.code, error.message]).toEqual([
      "unreachable",
      `GET /api/assembly-runs/{id}: Lore did not answer at ${stub.url} within 50 ms`,
    ]);
  });

  it("rejects with unreachable once timeoutMs passes with no answer", async () => {
    const stub = await startStubLore();

    stub.answer({ status: 200, hangs: true });
    const error = await rejectionOf(
      new LoreClient({ url: stub.url, token: TOKEN, timeoutMs: 50 }).runs.get(
        "run-1",
      ),
    );

    await stub.close();

    expect([error.code, error.message]).toEqual([
      "unreachable",
      `GET /api/assembly-runs/{id}: Lore did not answer at ${stub.url} within 50 ms`,
    ]);
  });
});

describe("LoreClient.project", () => {
  it.each(["acme", "acme/payments/extra", "/payments", "acme/"])(
    "refuses %s with bad_request",
    (repo) => {
      const lore = new LoreClient({ url: "http://127.0.0.1:1", token: TOKEN });

      expect(() => lore.project(repo)).toThrow(
        new LoreError({
          code: "bad_request",
          message: `project: "${repo}" is not a repository; name it as owner/name`,
        }),
      );
    },
  );
});

const MISSING_VARIABLES: [Record<string, string>, string][] = [
  [{ LORE_TOKEN: TOKEN }, "LORE_API_URL"],
  [{ LORE_API_URL: "", LORE_TOKEN: TOKEN }, "LORE_API_URL"],
  [{ LORE_API_URL: "https://lore.example.com" }, "LORE_TOKEN"],
  [{ LORE_API_URL: "https://lore.example.com", LORE_TOKEN: "" }, "LORE_TOKEN"],
];

describe("LoreClient.fromEnv", () => {
  it("builds a client for LORE_API_URL with LORE_TOKEN", async () => {
    const stub = await startStubLore();

    stub.answer({ status: 200, body: { runs: [], next_cursor: null } });
    await LoreClient.fromEnv({
      LORE_API_URL: stub.url,
      LORE_TOKEN: TOKEN,
    }).runs.list();
    await stub.close();

    expect(
      stub.received.map(({ url, authorization }) => ({ url, authorization })),
    ).toEqual([
      {
        url: "/api/floor-runs?startItems=true",
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
  });

  it.each(MISSING_VARIABLES)(
    "throws not_configured naming the missing variable for %o",
    (environment, missing) => {
      expect(() => LoreClient.fromEnv(environment)).toThrow(
        new LoreError({
          code: "not_configured",
          message: `LoreClient.fromEnv: ${missing} is not set`,
        }),
      );
    },
  );
});
