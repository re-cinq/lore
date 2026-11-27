import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

interface SecretStoragePort {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

interface ConfigPort {
  get<T = string>(section: string): T | undefined;
  update(
    section: string,
    value: unknown,
    configurationTarget?: boolean,
  ): PromiseLike<void>;
}

interface PairingPrompt {
  code: string;
  url: string;
}

interface PairingAuthModule {
  signIn(deps: {
    secrets: SecretStoragePort;
    config: ConfigPort;
    showPairing?: (prompt: PairingPrompt) => PromiseLike<void> | void;
    pollIntervalMs?: number;
  }): Promise<unknown>;
  signOut(deps: {
    secrets: SecretStoragePort;
    config: ConfigPort;
  }): Promise<void>;
  resolveCredentials(deps: {
    secrets: SecretStoragePort;
    config: ConfigPort;
  }): Promise<{ apiUrl: string; token: string } | null>;
}

interface MockLoreServer {
  apiUrl: string;
  pairingRequests: Array<Record<string, unknown>>;
  claimSecrets: string[];
  logoutAuthHeaders: string[];
}

const ORIGINAL_GIT_CONFIG_GLOBAL = process.env.GIT_CONFIG_GLOBAL;
const PAIRING_CODE = "ABCD2345";
const PAIRING_SECRET = "pair-secret-1";
const EXPIRES_AT = "2026-11-26T10:10:00.000Z";
const SESSION_TOKEN = "lore_pair_session_1";

describe("VS Code extension pairing authentication (FR-103, FR-354, FR-356, FR-357, FR-411, FR-361, FR-362)", () => {
  const servers: Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    restoreGitConfigEnv();
    await Promise.all(servers.splice(0).map(closeServer));

    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("signs in through lore-api pairing, stores the session in SecretStorage, and clears lore.token and lore.ingest-token", async () => {
    const auth = await loadPairingAuth();
    const lore = await startLoreServer(servers, {
      available: true,
      pendingClaimsBeforeConfirm: 1,
    });

    prepareTempGitConfig(tempDirs, {
      apiUrl: lore.apiUrl,
      ingestToken: "legacy-git-token",
    });
    const secrets = createSecretStore();
    const config = createConfigStore({ token: "legacy-setting-token" });
    const shownPrompts: PairingPrompt[] = [];

    await auth.signIn({
      secrets: secrets.port,
      config,
      showPairing: (prompt) => {
        shownPrompts.push(prompt);
      },
      pollIntervalMs: 10,
    });

    expect({
      pairingRequests: lore.pairingRequests,
      claimSecrets: lore.claimSecrets,
      shownCode: shownPrompts[0]?.code,
      hasPairPath: shownPrompts[0]?.url.includes("/auth/pair") ?? false,
      hasCodeInUrl: shownPrompts[0]?.url.includes(PAIRING_CODE) ?? false,
      storedSecrets: [...secrets.entries.values()],
      settingToken: config.get<string>("token"),
      gitIngestToken: readGlobalGitConfig("lore.ingest-token"),
    }).toEqual({
      pairingRequests: [{ client_kind: "vscode-extension" }],
      claimSecrets: [PAIRING_SECRET, PAIRING_SECRET],
      shownCode: PAIRING_CODE,
      hasPairPath: true,
      hasCodeInUrl: true,
      storedSecrets: [SESSION_TOKEN],
      settingToken: undefined,
      gitIngestToken: null,
    });
  });

  it("sends the SecretStorage session when pairing is on and ignores lore.token and lore.ingest-token", async () => {
    const auth = await loadPairingAuth();
    const lore = await startLoreServer(servers, {
      available: true,
      pendingClaimsBeforeConfirm: 0,
    });

    prepareTempGitConfig(tempDirs, {
      apiUrl: lore.apiUrl,
      ingestToken: "legacy-git-token",
    });
    const secrets = createSecretStore();
    const config = createConfigStore({ token: "legacy-setting-token" });
    const beforeSignIn = await auth.resolveCredentials({
      secrets: secrets.port,
      config,
    });

    await auth.signIn({
      secrets: secrets.port,
      config,
      showPairing: () => {},
      pollIntervalMs: 10,
    });
    await config.update("token", "legacy-setting-token");
    writeGlobalGitConfig("lore.ingest-token", "legacy-git-token");
    const afterSignIn = await auth.resolveCredentials({
      secrets: secrets.port,
      config,
    });

    expect({ beforeSignIn, afterSignIn }).toEqual({
      beforeSignIn: null,
      afterSignIn: { apiUrl: lore.apiUrl, token: SESSION_TOKEN },
    });
  });

  it("deletes the SecretStorage session and calls POST /api/auth/logout on sign-out", async () => {
    const auth = await loadPairingAuth();
    const lore = await startLoreServer(servers, {
      available: true,
      pendingClaimsBeforeConfirm: 0,
    });

    prepareTempGitConfig(tempDirs, { apiUrl: lore.apiUrl });
    const secrets = createSecretStore();
    const config = createConfigStore({});

    await auth.signIn({
      secrets: secrets.port,
      config,
      showPairing: () => {},
      pollIntervalMs: 10,
    });
    await auth.signOut({ secrets: secrets.port, config });
    const credentialsAfterSignOut = await auth.resolveCredentials({
      secrets: secrets.port,
      config,
    });

    expect({
      logoutAuthHeaders: lore.logoutAuthHeaders,
      storedSecretsAfterSignOut: [...secrets.entries.values()],
      credentialsAfterSignOut,
    }).toEqual({
      logoutAuthHeaders: [`Bearer ${SESSION_TOKEN}`],
      storedSecretsAfterSignOut: [],
      credentialsAfterSignOut: null,
    });
  });

  it("falls back to lore.token and git lore.ingest-token when pairing sign-in is off", async () => {
    const auth = await loadPairingAuth();
    const lore = await startLoreServer(servers, {
      available: false,
      pendingClaimsBeforeConfirm: 0,
    });

    prepareTempGitConfig(tempDirs, {
      apiUrl: lore.apiUrl,
      ingestToken: "legacy-git-token",
    });
    const secrets = createSecretStore();
    const config = createConfigStore({ token: "legacy-setting-token" });
    const fromSetting = await auth.resolveCredentials({
      secrets: secrets.port,
      config,
    });

    await config.update("token", undefined);
    const fromGitConfig = await auth.resolveCredentials({
      secrets: secrets.port,
      config,
    });

    expect({ fromSetting, fromGitConfig }).toEqual({
      fromSetting: { apiUrl: lore.apiUrl, token: "legacy-setting-token" },
      fromGitConfig: { apiUrl: lore.apiUrl, token: "legacy-git-token" },
    });
  });
});

async function loadPairingAuth(): Promise<PairingAuthModule> {
  const pairingAuthPath = "./pairing-auth.js";

  return (await import(pairingAuthPath)) as PairingAuthModule;
}

function createSecretStore(): {
  entries: Map<string, string>;
  port: SecretStoragePort;
} {
  const entries = new Map<string, string>();
  const port: SecretStoragePort = {
    async get(key) {
      return entries.get(key);
    },
    async store(key, value) {
      entries.set(key, value);
    },
    async delete(key) {
      entries.delete(key);
    },
  };

  return { entries, port };
}

function createConfigStore(initial: Record<string, string>): ConfigPort {
  const values = new Map<string, string>(Object.entries(initial));

  return {
    get<T = string>(section: string) {
      return values.get(section) as T | undefined;
    },
    async update(section: string, value: unknown) {
      if (value === undefined) {
        values.delete(section);

        return;
      }
      values.set(section, String(value));
    },
  };
}

function prepareTempGitConfig(
  tempDirs: string[],
  values: { apiUrl: string; ingestToken?: string },
): void {
  const dir = mkdtempSync(join(tmpdir(), "lore-vscode-pairing-"));

  tempDirs.push(dir);
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
  writeGlobalGitConfig("lore.api-url", values.apiUrl);

  if (values.ingestToken) {
    writeGlobalGitConfig("lore.ingest-token", values.ingestToken);
  }
}

function writeGlobalGitConfig(key: string, value: string): void {
  execFileSync("git", ["config", "--global", key, value], {
    encoding: "utf-8",
  });
}

function readGlobalGitConfig(key: string): string | null {
  const outcome = spawnSync("git", ["config", "--global", "--get", key], {
    encoding: "utf-8",
  });

  if (outcome.status !== 0) {
    return null;
  }
  const out = outcome.stdout.trim();

  return out.length > 0 ? out : null;
}

function restoreGitConfigEnv(): void {
  if (ORIGINAL_GIT_CONFIG_GLOBAL === undefined) {
    delete process.env.GIT_CONFIG_GLOBAL;

    return;
  }
  process.env.GIT_CONFIG_GLOBAL = ORIGINAL_GIT_CONFIG_GLOBAL;
}

async function startLoreServer(
  servers: Server[],
  options: { available: boolean; pendingClaimsBeforeConfirm: number },
): Promise<MockLoreServer> {
  const pairingRequests: Array<Record<string, unknown>> = [];
  const claimSecrets: string[] = [];
  const logoutAuthHeaders: string[] = [];
  let claimAttempts = 0;

  const server = createServer((req, res) => {
    void routeLoreRequest(req, res, {
      options,
      pairingRequests,
      claimSecrets,
      logoutAuthHeaders,
      nextClaimAttempt: () => {
        claimAttempts += 1;

        return claimAttempts;
      },
    });
  });

  servers.push(server);
  await listenOnLoopback(server);
  const address = server.address() as { port: number };

  return {
    apiUrl: `http://127.0.0.1:${address.port}`,
    pairingRequests,
    claimSecrets,
    logoutAuthHeaders,
  };
}

interface LoreRouteState {
  options: { available: boolean; pendingClaimsBeforeConfirm: number };
  pairingRequests: Array<Record<string, unknown>>;
  claimSecrets: string[];
  logoutAuthHeaders: string[];
  nextClaimAttempt: () => number;
}

const LORE_ROUTES: Record<
  string,
  (
    req: IncomingMessage,
    res: ServerResponse,
    state: LoreRouteState,
  ) => Promise<void> | void
> = {
  "GET /api/auth/pairings/available": (_req, res, state) => {
    sendJson(res, 200, { available: state.options.available });
  },
  "POST /api/auth/pairings": async (req, res, state) => {
    state.pairingRequests.push(await readJsonBody(req));
    sendJson(res, 201, {
      code: PAIRING_CODE,
      secret: PAIRING_SECRET,
      expires_at: EXPIRES_AT,
    });
  },
  "POST /api/auth/pairings/claim": (req, res, state) =>
    handleClaimRequest(req, res, state),
  "POST /api/auth/logout": (req, res, state) => {
    state.logoutAuthHeaders.push(String(req.headers.authorization ?? ""));
    sendJson(res, 200, { ok: true });
  },
};

async function routeLoreRequest(
  req: IncomingMessage,
  res: ServerResponse,
  state: LoreRouteState,
): Promise<void> {
  const handler = LORE_ROUTES[`${req.method} ${req.url}`];

  if (!handler) {
    sendJson(res, 404, { error: "not found" });

    return;
  }

  await handler(req, res, state);
}

async function handleClaimRequest(
  req: IncomingMessage,
  res: ServerResponse,
  state: {
    options: { pendingClaimsBeforeConfirm: number };
    claimSecrets: string[];
    nextClaimAttempt: () => number;
  },
): Promise<void> {
  const body = await readJsonBody(req);

  state.claimSecrets.push(String(body.secret ?? ""));

  if (state.nextClaimAttempt() <= state.options.pendingClaimsBeforeConfirm) {
    sendJson(res, 404, { error: "unknown or unconfirmed pairing" });

    return;
  }

  sendJson(res, 200, {
    token: SESSION_TOKEN,
    expires_at: EXPIRES_AT,
    user: { login: "alice", name: "Alice", avatar_url: "https://a/alice" },
  });
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<
    string,
    unknown
  >;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function listenOnLoopback(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}
