import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCredentials, signIn, signOut } from "./pairing-auth.js";

const ORIGINAL = process.env.GIT_CONFIG_GLOBAL;
let dir: string | undefined;

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }

  if (ORIGINAL === undefined) {
    delete process.env.GIT_CONFIG_GLOBAL;

    return;
  }
  process.env.GIT_CONFIG_GLOBAL = ORIGINAL;
});

describe("resolveCredentials when lore-api cannot say whether pairing is on (FR-362)", () => {
  it("keeps using the legacy lore.token setting", async () => {
    dir = mkdtempSync(join(tmpdir(), "lore-vscode-pairing-unit-"));
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
    execFileSync("git", [
      "config",
      "--global",
      "lore.api-url",
      "http://127.0.0.1:1",
    ]);
    const values: Record<string, string> = { token: "legacy" };

    const creds = await resolveCredentials({
      secrets: {
        get: async () => undefined,
        store: async () => {},
        delete: async () => {},
      },
      config: {
        get: <T = string>(k: string) => values[k] as T | undefined,
        update: async () => {},
      },
    });

    expect(creds).toEqual({ apiUrl: "http://127.0.0.1:1", token: "legacy" });
  });
});

describe("resolveCredentials with no API url (FR-354, FR-362)", () => {
  it("returns null even when a legacy token is set", async () => {
    dir = mkdtempSync(join(tmpdir(), "lore-vscode-pairing-unit-"));
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
    const values: Record<string, string> = { token: "legacy" };

    const creds = await resolveCredentials({
      secrets: {
        get: async () => "session",
        store: async () => {},
        delete: async () => {},
      },
      config: {
        get: <T = string>(k: string) => values[k] as T | undefined,
        update: async () => {},
      },
    });

    expect(creds).toBeNull();
  });
});

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
) => void | Promise<void>;

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

async function startServer(routes: Record<string, Handler>): Promise<string> {
  const server = createServer((req, res) => {
    const handler = routes[`${req.method} ${req.url}`];

    if (!handler) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end("{}");

      return;
    }
    void handler(req, res);
  });

  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as { port: number };

  return `http://127.0.0.1:${port}`;
}

function reply(status: number, body: string): Handler {
  return (_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  };
}

function useGitConfig(apiUrl: string, ingestToken?: string): void {
  dir = mkdtempSync(join(tmpdir(), "lore-vscode-pairing-unit-"));
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  execFileSync("git", ["config", "--global", "lore.api-url", apiUrl]);

  if (ingestToken) {
    execFileSync("git", [
      "config",
      "--global",
      "lore.ingest-token",
      ingestToken,
    ]);
  }
}

function readGitConfig(key: string): string | null {
  try {
    return execFileSync("git", ["config", "--global", key], {
      encoding: "utf-8",
    }).trim();
  } catch {
    return null;
  }
}

function makeDeps(initial: Record<string, string>) {
  const entries = new Map<string, string>();
  const values: Record<string, unknown> = { ...initial };

  return {
    entries,
    values,
    deps: {
      secrets: {
        get: async (k: string) => entries.get(k),
        store: async (k: string, v: string) => {
          entries.set(k, v);
        },
        delete: async (k: string) => {
          entries.delete(k);
        },
      },
      config: {
        get: <T = string>(k: string) => values[k] as T | undefined,
        update: async (k: string, v: unknown) => {
          values[k] = v;
        },
      },
      showPairing: () => {},
      pollIntervalMs: 5,
    },
  };
}

const PAIRING_ON = reply(200, JSON.stringify({ available: true }));
const PAIRING_CREATED = reply(
  201,
  JSON.stringify({
    code: "ABCD2345",
    secret: "s",
    expires_at: "2026-11-26T10:10:00.000Z",
  }),
);

describe("signIn when lore-api answers something that is not its answer (FR-103, FR-357, FR-411)", () => {
  it("refuses a claim answer with no session token and stores nothing nor clears the legacy tokens", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": PAIRING_CREATED,
      "POST /api/auth/pairings/claim": reply(
        200,
        JSON.stringify({ expires_at: "2026-11-26T10:10:00.000Z" }),
      ),
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    const outcome = await signIn(deps).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      outcome: "rejected",
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });

  it("refuses a claim answer that is not JSON and stores nothing nor clears the legacy tokens", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": PAIRING_CREATED,
      "POST /api/auth/pairings/claim": reply(200, "<html>proxy login</html>"),
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    const outcome = await signIn(deps).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      outcome: "rejected",
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });

  it("refuses when creating the pairing errors and stores nothing nor clears the legacy tokens", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": reply(500, JSON.stringify({ error: "x" })),
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    await expect(signIn(deps)).rejects.toThrow(/pairing request failed/);
    expect({
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });
});

describe("signOut when lore-api errors on logout (FR-361)", () => {
  it("still deletes the SecretStorage session so the client no longer sends it", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/logout": reply(500, JSON.stringify({ error: "x" })),
    });

    useGitConfig(apiUrl);
    const { deps, entries } = makeDeps({});

    entries.set("lore.session", "lore_pair_session_1");
    await signOut(deps);

    expect({
      stored: [...entries.values()],
      creds: await resolveCredentials(deps),
    }).toEqual({ stored: [], creds: null });
  });
});

describe("signIn refuses before any write when it may not pair (FR-103, FR-357, FR-362)", () => {
  it("refuses when pairing sign-in is off and creates no pairing, stores nothing nor clears the legacy tokens", async () => {
    let pairingsCreated = 0;
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": reply(
        200,
        JSON.stringify({ available: false }),
      ),
      "POST /api/auth/pairings": (req, res) => {
        pairingsCreated += 1;
        PAIRING_CREATED(req, res);
      },
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    await expect(signIn(deps)).rejects.toThrow(/pairing sign-in is not on/);
    expect({
      pairingsCreated,
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      pairingsCreated: 0,
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });

  it("refuses when lore.apiUrl is not configured and stores nothing nor clears the legacy tokens", async () => {
    dir = mkdtempSync(join(tmpdir(), "lore-vscode-pairing-unit-"));
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
    execFileSync("git", [
      "config",
      "--global",
      "lore.ingest-token",
      "legacy-git",
    ]);
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    await expect(signIn(deps)).rejects.toThrow(/apiUrl is not configured/);
    expect({
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });

  it("refuses a pairing answer with no code or secret before showing it or claiming", async () => {
    const claims: number[] = [];
    const shown: unknown[] = [];
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": reply(201, JSON.stringify({})),
      "POST /api/auth/pairings/claim": (req, res) => {
        claims.push(1);
        reply(400, JSON.stringify({ error: "invalid_body" }))(req, res);
      },
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries } = makeDeps({ token: "legacy-setting" });
    const outcome = await Promise.race([
      signIn({ ...deps, showPairing: (p) => void shown.push(p) }).then(
        () => "resolved",
        () => "rejected",
      ),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("still polling"), 1000),
      ),
    ]);

    expect({
      outcome,
      shown,
      claims: claims.length,
      stored: [...entries.values()],
    }).toEqual({ outcome: "rejected", shown: [], claims: 0, stored: [] });
  });
});

describe("signIn when lore-api fails while the pairing is being claimed (FR-103, FR-357, FR-411)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses when the claim connection drops and stores nothing nor clears the legacy tokens", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": PAIRING_CREATED,
      "POST /api/auth/pairings/claim": (req) => {
        req.socket.destroy();
      },
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });

    const outcome = await signIn(deps).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      outcome: "rejected",
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });

  it("refuses once the pairing window passes unconfirmed and stores nothing nor clears the legacy tokens", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": PAIRING_CREATED,
      "POST /api/auth/pairings/claim": reply(
        409,
        JSON.stringify({ error: "pending" }),
      ),
    });

    useGitConfig(apiUrl, "legacy-git");
    const { deps, entries, values } = makeDeps({ token: "legacy-setting" });
    const sixMinutesMs = 6 * 60 * 1000;
    let clock = 0;

    vi.spyOn(Date, "now").mockImplementation(() => (clock += sixMinutesMs));

    await expect(signIn(deps)).rejects.toThrow(/expired/);
    expect({
      stored: [...entries.values()],
      settingToken: values.token,
      gitToken: readGitConfig("lore.ingest-token"),
    }).toEqual({
      stored: [],
      settingToken: "legacy-setting",
      gitToken: "legacy-git",
    });
  });
});

describe("signOut with no session (FR-361)", () => {
  it("sends no logout to lore-api when SecretStorage holds no session", async () => {
    const logouts: Array<string | undefined> = [];
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/logout": (req, res) => {
        logouts.push(req.headers.authorization);
        reply(200, "{}")(req, res);
      },
    });

    useGitConfig(apiUrl);
    const { deps } = makeDeps({ token: "legacy-setting" });

    await signOut(deps);

    expect(logouts).toEqual([]);
  });
});

describe("signOut with no API url (FR-361)", () => {
  it("deletes the stored session and sends no logout when lore.apiUrl is not configured", async () => {
    const logouts: Array<string | undefined> = [];
    const apiUrl = await startServer({
      "POST /api/auth/logout": (req, res) => {
        logouts.push(req.headers.authorization);
        reply(200, "{}")(req, res);
      },
    });

    useGitConfig(apiUrl);
    execFileSync("git", ["config", "--global", "--unset", "lore.api-url"]);
    const { deps, entries } = makeDeps({});

    entries.set("lore.session", "lore_pair_session_1");
    await signOut(deps);

    expect({ stored: [...entries.values()], logouts }).toEqual({
      stored: [],
      logouts: [],
    });
  });
});

describe("signIn pairing link (FR-103)", () => {
  it("shows a link on the API url carrying the URL-encoded code", async () => {
    const apiUrl = await startServer({
      "GET /api/auth/pairings/available": PAIRING_ON,
      "POST /api/auth/pairings": reply(
        201,
        JSON.stringify({ code: "AB CD", secret: "s" }),
      ),
      "POST /api/auth/pairings/claim": reply(
        200,
        JSON.stringify({ token: "tok" }),
      ),
    });

    useGitConfig(apiUrl);
    const { deps } = makeDeps({});
    const prompts: Array<{ code: string; url: string }> = [];

    await signIn({
      ...deps,
      showPairing: (prompt) => {
        prompts.push(prompt);
      },
      pollIntervalMs: 10,
    });

    expect(prompts).toEqual([
      { code: "AB CD", url: `${apiUrl}/auth/pair?code=AB%20CD` },
    ]);
  });

  it("shows the link lore-api answers as pair_url", async () => {
    const pairUrl = "https://lore.example/auth/pair?code=ABCD2345";

    const { prompts } = await promptsOfSignIn({
      code: "ABCD2345",
      secret: "s",
      pair_url: pairUrl,
    });

    expect(prompts).toEqual([{ code: "ABCD2345", url: pairUrl }]);
  });

  it("builds the link from the API url when pair_url is null", async () => {
    const { apiUrl, prompts } = await promptsOfSignIn({
      code: "ABCD2345",
      secret: "s",
      pair_url: null,
    });

    expect(prompts).toEqual([
      { code: "ABCD2345", url: `${apiUrl}/auth/pair?code=ABCD2345` },
    ]);
  });

  it("builds the link from the API url when pair_url is not an http or https URL", async () => {
    const { apiUrl, prompts } = await promptsOfSignIn({
      code: "ABCD2345",
      secret: "s",
      pair_url: "javascript:alert(1)",
    });

    expect(prompts).toEqual([
      { code: "ABCD2345", url: `${apiUrl}/auth/pair?code=ABCD2345` },
    ]);
  });
});

async function promptsOfSignIn(
  pairing: Record<string, unknown>,
): Promise<{ apiUrl: string; prompts: Array<{ code: string; url: string }> }> {
  const apiUrl = await startServer({
    "GET /api/auth/pairings/available": PAIRING_ON,
    "POST /api/auth/pairings": reply(201, JSON.stringify(pairing)),
    "POST /api/auth/pairings/claim": reply(
      200,
      JSON.stringify({ token: "tok" }),
    ),
  });

  useGitConfig(apiUrl);
  const { deps } = makeDeps({});
  const prompts: Array<{ code: string; url: string }> = [];

  await signIn({
    ...deps,
    showPairing: (prompt) => {
      prompts.push(prompt);
    },
    pollIntervalMs: 10,
  });

  return { apiUrl, prompts };
}
