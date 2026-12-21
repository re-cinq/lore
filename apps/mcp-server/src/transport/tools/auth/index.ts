import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { setApiTokenSource } from "@re-cinq/lore-server-core/outbound/proxy.js";
import { currentCallerBearer } from "@re-cinq/lore-shared/http/caller-bearer.js";
import {
  createSessionManager,
  type CredentialState,
  type SessionManager,
} from "../../../work/auth/session-manager.js";
import { createSessionStore } from "../../../work/auth/session-store.js";

export const SIGN_IN_PROMPT =
  "Not signed in to Lore. Call lore_sign_in and show the person the code and the link it returns.";

// Tools that touch no Lore API credential stay callable while signed out.
const UNGATED = new Set([
  "lore_sign_in",
  "lore_sign_out",
  "lore_list_tests",
  "lore_run_test",
]);

/** Registers lore_sign_in / lore_sign_out, gates every later-registered API tool on the session, and makes the proxy send the session. Call before registering other tools. */
export function registerAuthTools(server: McpServer): void {
  const manager = createSessionManager({
    apiUrl: () => process.env.LORE_API_URL || undefined,
    store: createSessionStore(),
    unsetGitToken,
  });

  // The state the gate judged for the call in flight, so one call probes once.
  const judged = new AsyncLocalStorage<CredentialState>();

  installTokenSource(manager, judged);
  registerSignInEndpoints(server, manager);
  gateRegisteredTools(server, manager, judged);
}

function installTokenSource(
  manager: SessionManager,
  judged: AsyncLocalStorage<CredentialState>,
): void {
  setApiTokenSource(async () => {
    const current = judged.getStore() ?? (await manager.state());

    if (current.mode === "session") {
      return current.token;
    }

    return current.mode === "legacy"
      ? process.env.LORE_INGEST_TOKEN
      : undefined;
  });
}

function registerSignInEndpoints(
  server: McpServer,
  manager: SessionManager,
): void {
  server.tool(
    "lore_sign_in",
    "Sign in to Lore through a pairing. Returns a code and a link to show the person; the server signs in by itself once they confirm.",
    async () => textReply(await manager.signIn()),
  );
  server.tool(
    "lore_sign_out",
    "Sign out of Lore: ends the session in lore-api and deletes it from this machine.",
    async () => textReply(await manager.signOut()),
  );
}

function gateRegisteredTools(
  server: McpServer,
  manager: SessionManager,
  judged: AsyncLocalStorage<CredentialState>,
): void {
  const original = server.tool.bind(server) as (...args: unknown[]) => unknown;

  (server as { tool: unknown }).tool = (...args: unknown[]) => {
    const name = args[0] as string;
    const handler = args[args.length - 1];

    if (UNGATED.has(name) || typeof handler !== "function") {
      return original(...args);
    }

    const gated = wrapWithSessionGate(
      handler as (...a: unknown[]) => unknown,
      manager,
      judged,
    );

    return original(...args.slice(0, -1), gated);
  };
}

function wrapWithSessionGate(
  handler: (...args: unknown[]) => unknown,
  manager: SessionManager,
  judged: AsyncLocalStorage<CredentialState>,
) {
  return async (...handlerArgs: unknown[]) => {
    // A caller the HTTP gateway admitted with a bearer of its own (a signed-in person, a visit) calls lore-api with that bearer; the laptop's pairing session is not theirs to need (ADR-057).
    if (currentCallerBearer()) {
      return handler(...handlerArgs);
    }
    const current = await manager.state();

    if (current.mode === "sign-in-required") {
      return textReply(SIGN_IN_PROMPT);
    }

    return judged.run(current, () => handler(...handlerArgs));
  };
}

function textReply(message: string) {
  return { content: [{ type: "text" as const, text: message }] };
}

function unsetGitToken(): Promise<void> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["config", "--global", "--unset-all", "lore.ingest-token"],
      () => resolve(),
    );
  });
}
