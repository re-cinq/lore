import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { enforceTrue } from "../../lib/enforce.js";
import {
  UtopiaError,
  utopiaClientFrom,
  utopiaAutoSetupConfigured,
  utopiaConfigured,
} from "./utopia-client.js";
import { tombstone } from "../../domain/utopia/statements.js";

interface Seen {
  method: string;
  url: string;
  authorization: string;
  contentType: string;
  body: string;
}

const seen: Seen[] = [];
let failPushesLeft = 0;
let answerDelayMs = 0;
let slowPushesLeft = 0;
let server: Server;
let baseUrl: string;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

const ROUTES: Record<string, (body: string) => [number, unknown]> = {
  "POST /api/v1/sources/src-1/statements": (body) =>
    JSON.parse(body).deleted
      ? [200, { action: "marked_missing" }]
      : [200, { action: "created" }],
  "POST /api/v1/sources/src-mem/ingest": () => [200, { action: "updated" }],
  "POST /api/v1/sources/src-422/statements": () => [
    422,
    { error: "x".repeat(400) },
  ],
  "GET /api/v1/workspaces/ws-1/kbs": () => [
    200,
    [{ id: "kb-1", name: "re-cinq/lore" }],
  ],
  "POST /api/v1/workspaces/ws-1/kbs": (body) => [
    201,
    { id: "kb-2", name: JSON.parse(body).name },
  ],
  "POST /api/v1/kbs/kb-1/ontology/imports": () => [
    200,
    { import_id: "imp-1", plan: {} },
  ],
  "POST /api/v1/kbs/kb-1/review/alignment/kind-words/Statement": () => [
    200,
    { ok: true },
  ],
  "PATCH /api/v1/kbs/kb-1": () => [
    200,
    { id: "kb-1", name: "re-cinq/lore", visibility: "restricted" },
  ],
  "GET /api/v1/kbs/kb-1/members": () => [
    200,
    {
      members: [
        { user_id: "u-lore", email: "lore@example.test", role: "admin" },
      ],
    },
  ],
  "PATCH /api/v1/kbs/kb-1/sources/src-9": () => [200, { id: "src-9" }],
  "POST /api/v1/kbs/kb-1/sources/src-9/re-extract": () => [200, { ok: true }],
  "DELETE /api/v1/kbs/kb-1/sources/src-9": () => [200, { ok: true }],
  "POST /api/v1/kbs/kb-1/sources": () => [
    201,
    { ingest_token: "utp_secret", source: { id: "src-9" } },
  ],
};

const answerOf = (req: IncomingMessage, body: string): [number, unknown] => {
  if (failPushesLeft > 0 && req.url?.endsWith("/statements")) {
    failPushesLeft -= 1;

    return [503, { error: "busy" }];
  }
  const route = ROUTES[`${req.method} ${req.url}`];

  return route ? route(body) : [404, { error: "none" }];
};

const delayOf = (req: IncomingMessage, status: number): number => {
  if (
    status < 500 &&
    slowPushesLeft > 0 &&
    /\/(statements|ingest)$/.test(req.url ?? "")
  ) {
    slowPushesLeft -= 1;

    return 200;
  }

  return answerDelayMs;
};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);

    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      authorization: String(req.headers.authorization ?? ""),
      contentType: String(req.headers["content-type"] ?? ""),
      body,
    });
    const [status, payload] = answerOf(req, body);

    await new Promise((resolve) => setTimeout(resolve, delayOf(req, status)));

    res.setHeader("content-type", "application/json");
    res.statusCode = status;
    res.end(JSON.stringify(payload));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();

  enforceTrue(
    !(addr === null || typeof addr === "string"),
    Error,
    "no server address",
  );
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
  failPushesLeft = 0;
  slowPushesLeft = 0;
});

const client = () =>
  utopiaClientFrom({ UTOPIA_API_URL: baseUrl }, { retryDelayMs: 1 });

const hurried = () =>
  utopiaClientFrom(
    { UTOPIA_API_URL: baseUrl },
    { retryDelayMs: 1, requestTimeoutMs: 50 },
  );

const PUSH = {
  externalId: "doc:specs/x/spec.md",
  doc_time: "2026-10-15T10:00:00Z",
  e: [["re-cinq/lore", "Repository", true] as const],
  s: [],
};

describe("utopiaConfigured", () => {
  it("is true with UTOPIA_API_URL set and false without it", () => {
    expect([
      utopiaConfigured({ UTOPIA_API_URL: baseUrl }),
      utopiaConfigured({}),
    ]).toEqual([true, false]);
  });
});

describe("utopiaAutoSetupConfigured", () => {
  it("is true with the URL, the token and the workspace id set, and false when any one of them is missing", () => {
    const all = {
      UTOPIA_API_URL: baseUrl,
      UTOPIA_TOKEN: "utp_pat_1",
      UTOPIA_WORKSPACE_ID: "ws-1",
    };

    expect([
      utopiaAutoSetupConfigured(all),
      utopiaAutoSetupConfigured({ ...all, UTOPIA_API_URL: "" }),
      utopiaAutoSetupConfigured({ ...all, UTOPIA_TOKEN: undefined }),
      utopiaAutoSetupConfigured({ ...all, UTOPIA_WORKSPACE_ID: "" }),
    ]).toEqual([true, false, false, false]);
  });
});

describe("pushDocument", () => {
  it("posts memory:claude-bogdan/gotchas to the api source src-mem under its key and returns updated", async () => {
    const document = {
      external_id: "memory:claude-bogdan/gotchas",
      filename: "gotchas",
      content: "gotchas\n\nOpen node-local-dns.",
      doc_time: "2026-10-19T08:30:00+00:00",
    };
    const outcome = await client().pushDocument(
      { id: "src-mem", key: "utp_mem" },
      document,
    );

    expect({ outcome, seen }).toEqual({
      outcome: { action: "updated" },
      seen: [
        {
          method: "POST",
          url: "/api/v1/sources/src-mem/ingest",
          authorization: "Bearer utp_mem",
          contentType: "application/json",
          body: JSON.stringify(document),
        },
      ],
    });
  });
});

describe("pushStatements", () => {
  it("posts the item under the source key with external_id, doc_time and an empty notes list, and returns the action", async () => {
    const outcome = await client().pushStatements(
      { id: "src-1", key: "utp_key" },
      { ...PUSH, e: [["re-cinq/lore", "Repository", true]] },
    );

    expect({ outcome, seen }).toEqual({
      outcome: { action: "created" },
      seen: [
        {
          method: "POST",
          url: "/api/v1/sources/src-1/statements",
          authorization: "Bearer utp_key",
          contentType: "application/json",
          body: JSON.stringify({
            external_id: "doc:specs/x/spec.md",
            doc_time: "2026-10-15T10:00:00Z",
            e: [["re-cinq/lore", "Repository", true]],
            s: [],
            n: [],
          }),
        },
      ],
    });
  });

  it("posts a tombstone as external_id plus deleted true and returns marked_missing", async () => {
    const outcome = await client().pushStatements(
      { id: "src-1", key: "utp_key" },
      tombstone("doc:specs/x/spec.md"),
    );

    expect({ outcome, body: seen[0].body }).toEqual({
      outcome: { action: "marked_missing" },
      body: JSON.stringify({
        external_id: "doc:specs/x/spec.md",
        deleted: true,
      }),
    });
  });

  it("retries once after a 503 and returns the second answer", async () => {
    failPushesLeft = 1;
    const outcome = await client().pushStatements(
      { id: "src-1", key: "utp_key" },
      tombstone("doc:specs/x/spec.md"),
    );

    expect({ outcome, requests: seen.length }).toEqual({
      outcome: { action: "marked_missing" },
      requests: 2,
    });
  });

  it("gives up after two 503s with a UtopiaError carrying the status", async () => {
    failPushesLeft = 2;

    await expect(
      client().pushStatements(
        { id: "src-1", key: "utp_key" },
        tombstone("doc:specs/x/spec.md"),
      ),
    ).rejects.toMatchObject({ name: "UtopiaError", status: 503 });
  });

  it("throws a UtopiaError with the status and the first 300 body characters on a 422 without retrying", async () => {
    const failure = await client()
      .pushStatements({ id: "src-422", key: "utp_key" }, tombstone("doc:x"))
      .catch((error: unknown) => error);

    expect({
      instance: failure instanceof UtopiaError,
      status: (failure as UtopiaError).status,
      bodyLength: (failure as UtopiaError).body.length,
      requests: seen.length,
    }).toEqual({ instance: true, status: 422, bodyLength: 300, requests: 1 });
  });
});

describe("a push Utopia does not answer in time", () => {
  it("sends doc:specs/x/spec.md again after its first push timed out and returns the second answer", async () => {
    slowPushesLeft = 1;
    const outcome = await hurried().pushStatements(
      { id: "src-1", key: "utp_key" },
      tombstone("doc:specs/x/spec.md"),
    );

    expect({ outcome, requests: seen.length }).toEqual({
      outcome: { action: "marked_missing" },
      requests: 2,
    });
  });

  it("sends memory:a again after its first push to the api source timed out", async () => {
    slowPushesLeft = 1;
    const outcome = await hurried().pushDocument(
      { id: "src-mem", key: "utp_mem" },
      { external_id: "memory:a", filename: "a", content: "a" },
    );

    expect({ outcome, requests: seen.length }).toEqual({
      outcome: { action: "updated" },
      requests: 2,
    });
  });

  it("gives up with the TimeoutError after three pushes of doc:specs/x/spec.md timed out", async () => {
    slowPushesLeft = 5;
    const failure = await hurried()
      .pushStatements(
        { id: "src-1", key: "utp_key" },
        tombstone("doc:specs/x/spec.md"),
      )
      .catch((error: unknown) => (error as Error).name);

    expect({ failure, requests: seen.length }).toEqual({
      failure: "TimeoutError",
      requests: 3,
    });
  });

  it("sends doc:specs/x/spec.md a third time when it was answered 503 and its second push timed out", async () => {
    failPushesLeft = 1;
    slowPushesLeft = 1;
    const outcome = await hurried().pushStatements(
      { id: "src-1", key: "utp_key" },
      tombstone("doc:specs/x/spec.md"),
    );

    expect({ outcome, requests: seen.length }).toEqual({
      outcome: { action: "marked_missing" },
      requests: 3,
    });
  });

  it("checks write ownership before retrying a refused statement push", async () => {
    failPushesLeft = 1;
    const beforeAttempt = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("coverage lock lost"));

    await expect(
      hurried().pushStatements(
        { id: "src-1", key: "utp_key" },
        tombstone("doc:specs/x/spec.md"),
        beforeAttempt,
      ),
    ).rejects.toThrow("coverage lock lost");
    expect(seen.map(({ url }) => url)).toEqual([
      "/api/v1/sources/src-1/statements",
    ]);
  });

  it("does not create the base Workspace default again when its creation timed out", async () => {
    answerDelayMs = 200;

    try {
      const failure = await hurried()
        .withCredential("jwt-1")
        .createKnowledgeBase("ws-1", "Workspace default")
        .catch((error: unknown) => (error as Error).name);

      expect({ failure, requests: seen.length }).toEqual({
        failure: "TimeoutError",
        requests: 1,
      });
    } finally {
      answerDelayMs = 0;
    }
  });
});

const TOKEN_REFUSED = {
  failure:
    "the Utopia token is not a valid bearer: it must be visible ASCII characters only",
  requests: 0,
};

const refusalFor = async (token: string) => ({
  failure: await client()
    .withCredential(token)
    .listKnowledgeBases("ws-1")
    .then(
      () => "",
      (error: Error) => error.message,
    ),
  requests: seen.length,
});

describe("withCredential", () => {
  it("lists a workspace's knowledge bases under the session token", async () => {
    const kbs = await client()
      .withCredential("jwt-1")
      .listKnowledgeBases("ws-1");

    expect({ kbs, authorization: seen[0].authorization }).toEqual({
      kbs: [{ id: "kb-1", name: "re-cinq/lore" }],
      authorization: "Bearer jwt-1",
    });
  });

  it("sends a utp_pat_1 write token as the bearer of the same request", async () => {
    await client().withCredential("utp_pat_1").listKnowledgeBases("ws-1");

    expect(seen[0]).toMatchObject({
      method: "GET",
      url: "/api/v1/workspaces/ws-1/kbs",
      authorization: "Bearer utp_pat_1",
    });
  });

  it("creates a restricted knowledge base of kind knowledge with no ontology packs", async () => {
    const kb = await client()
      .withCredential("jwt-1")
      .createKnowledgeBase("ws-1", "re-cinq/lore");

    expect({ kb, body: JSON.parse(seen[0].body) }).toEqual({
      kb: { id: "kb-2", name: "re-cinq/lore" },
      body: {
        name: "re-cinq/lore",
        visibility: "restricted",
        kind: "knowledge",
        ontology_packs: [],
      },
    });
  });

  it("creates an open knowledge base when asked for one", async () => {
    await client()
      .withCredential("jwt-1")
      .createKnowledgeBase("ws-1", "Workspace default", "open");

    expect(JSON.parse(seen[0].body)).toMatchObject({ visibility: "open" });
  });

  it("restricts kb-1 with a PATCH carrying the visibility alone under the session token", async () => {
    const kb = await client()
      .withCredential("jwt-1")
      .restrictKnowledgeBase("kb-1");

    expect({ kb, call: seen[0] }).toMatchObject({
      kb: { id: "kb-1", visibility: "restricted" },
      call: {
        method: "PATCH",
        url: "/api/v1/kbs/kb-1",
        authorization: "Bearer jwt-1",
        body: JSON.stringify({ visibility: "restricted" }),
      },
    });
  });

  it("opens kb-1 again with a PATCH carrying the visibility open alone under the session token", async () => {
    await client().withCredential("jwt-1").openKnowledgeBase("kb-1");

    expect(seen[0]).toMatchObject({
      method: "PATCH",
      url: "/api/v1/kbs/kb-1",
      authorization: "Bearer jwt-1",
      body: JSON.stringify({ visibility: "open" }),
    });
  });

  it("lists the members of kb-1 with a GET under the session token", async () => {
    const members = await client()
      .withCredential("jwt-1")
      .listKnowledgeBaseMembers("kb-1");

    expect({ members, call: seen[0] }).toMatchObject({
      members: [
        { user_id: "u-lore", email: "lore@example.test", role: "admin" },
      ],
      call: {
        method: "GET",
        url: "/api/v1/kbs/kb-1/members",
        authorization: "Bearer jwt-1",
      },
    });
  });

  it("refuses a token with a newline before any request, with a message that holds no part of it", async () => {
    expect(await refusalFor("jwt-line\nsecret-part")).toEqual(TOKEN_REFUSED);
  });

  it("refuses a token with a non-ASCII character before any request, with a message that holds no part of it", async () => {
    expect(await refusalFor("jwt-line\u00e9secret-part")).toEqual(
      TOKEN_REFUSED,
    );
  });

  it("imports the ontology as a multipart turtle file named lore-ontology.ttl", async () => {
    const imported = await client()
      .withCredential("jwt-1")
      .importOntology("kb-1", "@prefix lore: <x> .", "lore-ontology.ttl");

    expect({
      imported,
      multipart: seen[0].contentType.startsWith("multipart/form-data"),
      filename: seen[0].body.includes('filename="lore-ontology.ttl"'),
      turtle: seen[0].body.includes("@prefix lore: <x> ."),
      type: seen[0].body.includes("Content-Type: text/turtle"),
    }).toEqual({
      imported: { importId: "imp-1" },
      multipart: true,
      filename: true,
      turtle: true,
      type: true,
    });
  });

  it("waits past the 50ms request timeout for an import Utopia answers after 200ms, while a push that slow is aborted", async () => {
    const patient = utopiaClientFrom(
      { UTOPIA_API_URL: baseUrl },
      { retryDelayMs: 1, requestTimeoutMs: 50, importTimeoutMs: 2_000 },
    );

    answerDelayMs = 200;

    try {
      const imported = await patient
        .withCredential("jwt-1")
        .importOntology("kb-1", "@prefix lore: <x> .", "lore-ontology.ttl");
      const push = await patient
        .pushStatements({ id: "src-1", key: "utp_k" }, tombstone("doc:a.md"))
        .then(
          () => "answered",
          (error: unknown) => (error as Error).name,
        );

      expect({ imported, push }).toEqual({
        imported: { importId: "imp-1" },
        push: "TimeoutError",
      });
    } finally {
      answerDelayMs = 0;
    }
  });

  it("binds a kind word to its class key", async () => {
    await client()
      .withCredential("jwt-1")
      .bindKindWord("kb-1", "Statement", "statement");

    expect(seen[0]).toMatchObject({
      url: "/api/v1/kbs/kb-1/review/alignment/kind-words/Statement",
      body: JSON.stringify({ class: "statement" }),
    });
  });

  it("creates a statements source and returns its id with the ingest token as the key", async () => {
    const source = await client()
      .withCredential("jwt-1")
      .createStatementsSource("kb-1", "lore");

    expect({ source, body: JSON.parse(seen[0].body) }).toEqual({
      source: { id: "src-9", key: "utp_secret" },
      body: { kind: "statements", name: "lore", config: {} },
    });
  });

  it("creates a statements source with config names identity when asked", async () => {
    await client()
      .withCredential("jwt-1")
      .createStatementsSource("kb-1", "test-coverage", { names: "identity" });

    expect(JSON.parse(seen[0].body)).toEqual({
      kind: "statements",
      name: "test-coverage",
      config: { names: "identity" },
    });
  });

  it("creates an api source named memories and returns its id with the ingest token as the key", async () => {
    const source = await client()
      .withCredential("jwt-1")
      .createApiSource("kb-1", "memories");

    expect({ source, body: JSON.parse(seen[0].body) }).toEqual({
      source: { id: "src-9", key: "utp_secret" },
      body: { kind: "api", name: "memories", config: {} },
    });
  });

  it("creates an api source named github with the config extract false", async () => {
    await client()
      .withCredential("jwt-1")
      .createApiSource("kb-1", "github", { extract: false });

    expect(JSON.parse(seen[0].body)).toEqual({
      kind: "api",
      name: "github",
      config: { extract: false },
    });
  });

  it("renames src-9 of kb-1 to commits with a PATCH carrying the name alone", async () => {
    await client()
      .withCredential("jwt-1")
      .renameSource("kb-1", "src-9", "commits");

    expect({ ...seen[0], body: JSON.parse(seen[0].body) }).toMatchObject({
      method: "PATCH",
      url: "/api/v1/kbs/kb-1/sources/src-9",
      body: { name: "commits" },
    });
  });

  it("re-extracts src-9 of kb-1 with a POST that carries no body", async () => {
    await client().withCredential("jwt-1").reExtractSource("kb-1", "src-9");

    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "/api/v1/kbs/kb-1/sources/src-9/re-extract",
      body: "",
    });
  });

  it("deletes src-9 of kb-1 with a DELETE that carries no body", async () => {
    await client().withCredential("jwt-1").deleteSource("kb-1", "src-9");

    expect(seen[0]).toMatchObject({
      method: "DELETE",
      url: "/api/v1/kbs/kb-1/sources/src-9",
      body: "",
    });
  });

  it("patches src-9 of kb-1 with the config extract false", async () => {
    await client()
      .withCredential("jwt-1")
      .patchSourceConfig("kb-1", "src-9", { extract: false });

    expect({ ...seen[0], body: JSON.parse(seen[0].body) }).toMatchObject({
      method: "PATCH",
      url: "/api/v1/kbs/kb-1/sources/src-9",
      body: { config: { extract: false } },
    });
  });
});
