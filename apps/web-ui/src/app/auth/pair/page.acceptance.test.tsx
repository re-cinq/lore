// @vitest-environment jsdom
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import { returnPathOf } from "@/lib/return-path";

const CREATED_AT = "2026-11-25T10:00:00.000Z";
const EXPIRES_AT = "2026-11-25T10:10:00.000Z";
const PAIRING_CODE = "ABCD2345";
const CLIENT_KIND = "vscode-extension";

const ORIGINAL_ENV = { ...process.env };
const confirmCalls: Array<{ code?: string }> = [];
let server: ReturnType<typeof createServer>;
let apiUrl: string;

beforeAll(async () => {
  installMatchMediaStub();
  server = createServer(handleLoreApiRequest);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as { port: number };

  apiUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  server.close();
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  confirmCalls.length = 0;
  process.env = { ...ORIGINAL_ENV, LORE_API_URL: apiUrl };
});

afterEach(() => {
  cleanup();
});

describe("Web UI pairing confirmation page (FR-417, FR-427)", () => {
  it("shows the pairing code, client kind, request time, and confirmation action before confirming", async () => {
    const pageModulePath = "./page";
    const { default: PairPage } = await import(pageModulePath);
    const element = await PairPage({
      searchParams: Promise.resolve({ code: PAIRING_CODE }),
    });
    const { container } = render(<ThemeProvider>{element}</ThemeProvider>);
    const content = container.textContent ?? "";
    const hasRequestTime =
      container.querySelector(`time[datetime="${CREATED_AT}"]`) !== null ||
      content.includes(new Date(CREATED_AT).toLocaleString()) ||
      content.includes(CREATED_AT);

    expect({
      hasCode: content.includes(PAIRING_CODE),
      hasClientKind: content.includes(CLIENT_KIND),
      hasRequestTime,
      hasConfirmButton:
        screen.queryByRole("button", { name: /confirm|approve|authorize/i }) !==
        null,
      confirmedBeforeClick: confirmCalls.length,
    }).toEqual({
      hasCode: true,
      hasClientKind: true,
      hasRequestTime: true,
      hasConfirmButton: true,
      confirmedBeforeClick: 0,
    });
  });

  it("preserves /auth/pair with its code query as the post-sign-in return path while keeping sign-in routes excluded", () => {
    expect({
      pairReturn: returnPathOf(`/auth/pair?code=${PAIRING_CODE}`),
      signInExcluded: returnPathOf("/auth/signin"),
    }).toEqual({
      pairReturn: `/auth/pair?code=${PAIRING_CODE}`,
      signInExcluded: "/",
    });
  });
});

function handleLoreApiRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (req.method === "GET") {
    handleLoreGetRequest(url, res);

    return;
  }

  if (req.method !== "POST" || url.pathname !== "/api/auth/pairings/confirm") {
    sendJson(res, 404, { error: "not found" });

    return;
  }

  recordPairingConfirm(req, res);
}

function handleLoreGetRequest(url: URL, res: ServerResponse): void {
  if (url.pathname === "/api/auth/me") {
    sendJson(res, 200, {
      login: "alice",
      name: "Alice",
      avatar_url: null,
      scopes: ["read", "write", "task", "webhook", "admin"],
      repos: ["acme/app"],
    });

    return;
  }

  if (!isPairingLookup(url)) {
    sendJson(res, 404, { error: "not found" });

    return;
  }

  sendJson(res, 200, {
    code: PAIRING_CODE,
    client_kind: CLIENT_KIND,
    created_at: CREATED_AT,
    expires_at: EXPIRES_AT,
  });
}

function recordPairingConfirm(req: IncomingMessage, res: ServerResponse): void {
  let raw = "";

  req.on("data", (chunk: Buffer) => {
    raw += chunk.toString();
  });
  req.on("end", () => {
    confirmCalls.push(raw ? (JSON.parse(raw) as { code?: string }) : {});
    sendJson(res, 200, { ok: true });
  });
}

function isPairingLookup(url: URL): boolean {
  if (url.pathname === `/api/auth/pairings/${PAIRING_CODE}`) {
    return true;
  }

  return (
    url.pathname === "/api/auth/pairings" &&
    url.searchParams.get("code") === PAIRING_CODE
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function installMatchMediaStub(): void {
  const mediaQueryList = {
    matches: false,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  };

  Object.defineProperty(window, "matchMedia", {
    value: () => mediaQueryList,
    configurable: true,
    writable: true,
  });
}
