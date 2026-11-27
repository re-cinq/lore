import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const vscodeHost = vi.hoisted(() => ({
  commands: new Map<string, () => Promise<void>>(),
  disposedCommands: [] as string[],
  infoMessages: [] as string[],
  errorMessages: [] as string[],
  openedUrls: [] as string[],
  configValues: new Map<string, unknown>(),
}));

vi.mock("vscode", () => ({
  commands: {
    registerCommand: (commandId: string, handler: () => Promise<void>) => {
      vscodeHost.commands.set(commandId, handler);

      return {
        dispose: () => {
          vscodeHost.disposedCommands.push(commandId);
        },
      };
    },
  },
  window: {
    showInformationMessage: (message: string) => {
      vscodeHost.infoMessages.push(message);

      return Promise.resolve(undefined);
    },
    showErrorMessage: (message: string) => {
      vscodeHost.errorMessages.push(message);

      return Promise.resolve(undefined);
    },
  },
  env: {
    openExternal: async (uri: { parsedFromUri: string }) => {
      vscodeHost.openedUrls.push(uri.parsedFromUri);

      return uri.parsedFromUri.length > 0;
    },
  },
  Uri: {
    parse: (rawUrl: string) => ({ parsedFromUri: rawUrl }),
  },
  workspace: {
    getConfiguration: (section: string) => ({
      get: <T = string>(key: string): T | undefined =>
        section === "lore"
          ? (vscodeHost.configValues.get(key) as T | undefined)
          : undefined,
      update: async (key: string, value: unknown) => {
        if (section !== "lore") {
          return;
        }

        if (value === undefined) {
          vscodeHost.configValues.delete(key);

          return;
        }
        vscodeHost.configValues.set(key, value);
      },
    }),
  },
}));

import type * as vscode from "vscode";
import { authSubscriptions } from "./auth-command.js";

const ORIGINAL_GIT_CONFIG_GLOBAL = process.env.GIT_CONFIG_GLOBAL;
const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  resetVscodeHost();
  restoreGitConfigGlobal();
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );

  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("authSubscriptions commands (FR-103, FR-361, FR-411)", () => {
  it("registers lore.signIn, shows the pairing code, opens the pairing URL, stores the session, and notifies onAuthChanged", async () => {
    const pairUrl = "https://lore.example/auth/pair?code=ABCD2345";
    const apiUrl = await startRouteServer({
      "GET /api/auth/pairings/available": jsonReply(200, { available: true }),
      "POST /api/auth/pairings": jsonReply(201, {
        code: "ABCD2345",
        secret: "pair-secret-1",
        pair_url: pairUrl,
      }),
      "POST /api/auth/pairings/claim": jsonReply(200, {
        token: "lore_pair_session_1",
      }),
    });

    isolateGitConfig();
    vscodeHost.configValues.set("apiUrl", apiUrl);
    vscodeHost.configValues.set("token", "legacy-setting-token");
    const { entries, secrets } = makeSecretStorage();
    let authChangedCount = 0;
    const disposables = authSubscriptions(secrets, () => {
      authChangedCount += 1;
    });

    await invokeCommand("lore.signIn");

    for (const disposable of disposables) {
      disposable.dispose();
    }

    expect({
      registeredCommands: [...vscodeHost.commands.keys()],
      disposedCommands: vscodeHost.disposedCommands,
      infoMessages: vscodeHost.infoMessages,
      errorMessages: vscodeHost.errorMessages,
      openedUrls: vscodeHost.openedUrls,
      storedSession: entries.get("lore.session"),
      settingToken: vscodeHost.configValues.get("token"),
      authChangedCount,
    }).toEqual({
      registeredCommands: ["lore.signIn", "lore.signOut"],
      disposedCommands: ["lore.signIn", "lore.signOut"],
      infoMessages: [
        "Lore: confirm pairing code ABCD2345 in your browser.",
        "Lore: signed in.",
      ],
      errorMessages: [],
      openedUrls: [pairUrl],
      storedSession: "lore_pair_session_1",
      settingToken: undefined,
      authChangedCount: 1,
    });
  });

  it("shows an error message and leaves onAuthChanged uncalled when pairing sign-in fails", async () => {
    const apiUrl = await startRouteServer({
      "GET /api/auth/pairings/available": jsonReply(200, { available: false }),
    });

    isolateGitConfig();
    vscodeHost.configValues.set("apiUrl", apiUrl);
    const { entries, secrets } = makeSecretStorage();
    let authChangedCount = 0;

    authSubscriptions(secrets, () => {
      authChangedCount += 1;
    });
    await invokeCommand("lore.signIn");

    expect({
      infoMessages: vscodeHost.infoMessages,
      errorMessages: vscodeHost.errorMessages,
      openedUrls: vscodeHost.openedUrls,
      storedSecrets: [...entries.values()],
      authChangedCount,
    }).toEqual({
      infoMessages: [],
      errorMessages: [
        "Lore: sign-in failed: pairing sign-in is not on for this install",
      ],
      openedUrls: [],
      storedSecrets: [],
      authChangedCount: 0,
    });
  });

  it("formats a non-Error rejection in showErrorMessage without calling onAuthChanged", async () => {
    const apiUrl = await startRouteServer({
      "GET /api/auth/pairings/available": jsonReply(200, { available: true }),
      "POST /api/auth/pairings": jsonReply(201, {
        code: "ABCD2345",
        secret: "pair-secret-1",
      }),
      "POST /api/auth/pairings/claim": jsonReply(200, {
        token: "lore_pair_session_1",
      }),
    });

    isolateGitConfig();
    vscodeHost.configValues.set("apiUrl", apiUrl);
    const failingSecrets = makeRejectingSecretStorage("keychain locked");
    let authChangedCount = 0;

    authSubscriptions(failingSecrets, () => {
      authChangedCount += 1;
    });
    await invokeCommand("lore.signIn");

    expect({
      errorMessages: vscodeHost.errorMessages,
      authChangedCount,
    }).toEqual({
      errorMessages: ["Lore: sign-in failed: keychain locked"],
      authChangedCount: 0,
    });
  });

  it("deletes the session, calls logout, shows signed-out message, and notifies onAuthChanged on lore.signOut", async () => {
    const logoutAuthHeaders: Array<string | undefined> = [];
    const apiUrl = await startRouteServer({
      "POST /api/auth/logout": (req, res) => {
        logoutAuthHeaders.push(req.headers.authorization);
        jsonReply(200, { ok: true })(req, res);
      },
    });

    isolateGitConfig();
    vscodeHost.configValues.set("apiUrl", apiUrl);
    const { entries, secrets } = makeSecretStorage({
      "lore.session": "lore_pair_session_1",
    });
    let authChangedCount = 0;

    authSubscriptions(secrets, () => {
      authChangedCount += 1;
    });
    await invokeCommand("lore.signOut");

    expect({
      logoutAuthHeaders,
      storedSecrets: [...entries.values()],
      infoMessages: vscodeHost.infoMessages,
      errorMessages: vscodeHost.errorMessages,
      authChangedCount,
    }).toEqual({
      logoutAuthHeaders: ["Bearer lore_pair_session_1"],
      storedSecrets: [],
      infoMessages: ["Lore: signed out."],
      errorMessages: [],
      authChangedCount: 1,
    });
  });
});

function resetVscodeHost(): void {
  vscodeHost.commands.clear();
  vscodeHost.disposedCommands.length = 0;
  vscodeHost.infoMessages.length = 0;
  vscodeHost.errorMessages.length = 0;
  vscodeHost.openedUrls.length = 0;
  vscodeHost.configValues.clear();
}

function restoreGitConfigGlobal(): void {
  if (ORIGINAL_GIT_CONFIG_GLOBAL === undefined) {
    delete process.env.GIT_CONFIG_GLOBAL;

    return;
  }
  process.env.GIT_CONFIG_GLOBAL = ORIGINAL_GIT_CONFIG_GLOBAL;
}

function isolateGitConfig(): void {
  const dir = mkdtempSync(join(tmpdir(), "lore-vscode-auth-cmd-"));

  tempDirs.push(dir);
  process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
}

function makeSecretStorage(initial: Record<string, string> = {}): {
  entries: Map<string, string>;
  secrets: vscode.SecretStorage;
} {
  const entries = new Map<string, string>(Object.entries(initial));
  const secrets = {
    get: async (key: string) => entries.get(key),
    store: async (key: string, value: string) => {
      entries.set(key, value);
    },
    delete: async (key: string) => {
      entries.delete(key);
    },
  } as unknown as vscode.SecretStorage;

  return { entries, secrets };
}

function makeRejectingSecretStorage(reason: string): vscode.SecretStorage {
  return {
    get: async () => undefined,
    store: () => Promise.reject(reason),
    delete: async () => {},
  } as unknown as vscode.SecretStorage;
}

async function invokeCommand(commandId: string): Promise<void> {
  const handler = vscodeHost.commands.get(commandId);

  enforceTrue(handler, Error, `Command ${commandId} was not registered`);

  await handler();
}

type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => void | Promise<void>;

async function startRouteServer(
  routes: Record<string, RouteHandler>,
): Promise<string> {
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

function jsonReply(status: number, body: unknown): RouteHandler {
  return (_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
}
