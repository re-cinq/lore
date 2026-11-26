// @vitest-environment jsdom
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { ReactElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";

const revalidatePath = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath }));

const { default: SettingsPage } = await import("./page");

const ORIGINAL_ENV = { ...process.env };
const STORED_TOKEN = "secret-ingest-token-value";
const API_URL = "https://lore.example.com";

let settingsRows: Array<{ key: string; value: string }> = [];
let recordedPuts: Array<{ entries: Array<{ key: string; value: string }> }> =
  [];
let apiServer: ReturnType<typeof createServer>;
let apiBaseUrl: string;

beforeAll(async () => {
  apiServer = createServer((req, res) => {
    void handleApiRequest(req, res);
  });
  await new Promise<void>((resolve) => {
    apiServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = apiServer.address() as { port: number };

  apiBaseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  apiServer.close();
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV, LORE_API_URL: apiBaseUrl };
  settingsRows = [];
  recordedPuts = [];
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings page removes shared ingest token (FR-399, FR-400, FR-401)", () => {
  it("does not show the ingest token input, label, or value even when GET /api/settings returns one", async () => {
    settingsRows = [
      { key: "api_url", value: API_URL },
      { key: "ingest_token", value: STORED_TOKEN },
    ];

    const { container } = await renderSettingsPage();
    const apiUrlInput = container.querySelector(
      'input[name="api_url"]',
    ) as HTMLInputElement | null;

    expect({
      apiUrlValue: apiUrlInput?.value ?? null,
      hasIngestTokenInput:
        container.querySelector('input[name="ingest_token"]') !== null,
      hasIngestTokenLabel: screen.queryByLabelText(/ingest token/i) !== null,
      showsStoredToken:
        document.body.textContent?.includes(STORED_TOKEN) ?? false,
    }).toEqual({
      apiUrlValue: API_URL,
      hasIngestTokenInput: false,
      hasIngestTokenLabel: false,
      showsStoredToken: false,
    });
  });

  it("offers no button that copies or regenerates the ingest token", async () => {
    settingsRows = [
      { key: "api_url", value: API_URL },
      { key: "ingest_token", value: STORED_TOKEN },
    ];

    await renderSettingsPage();
    const platformSection = screen.getByRole("region", { name: "Platform" });

    expect({
      platformCopyButton:
        within(platformSection).queryByRole("button", { name: /copy/i }) !==
        null,
      regenerateButton:
        screen.queryByRole("button", { name: /regenerate/i }) !== null,
    }).toEqual({
      platformCopyButton: false,
      regenerateButton: false,
    });
  });

  it("shows no install command or instruction that carries the ingest token", async () => {
    settingsRows = [
      { key: "api_url", value: API_URL },
      { key: "ingest_token", value: STORED_TOKEN },
    ];
    await renderSettingsPage();
    const withTokenText = document.body.textContent ?? "";

    cleanup();
    settingsRows = [{ key: "api_url", value: API_URL }];
    await renderSettingsPage();
    const withoutTokenText = document.body.textContent ?? "";

    expect({
      withTokenCarriesGitConfig: withTokenText.includes("lore.ingest-token"),
      withTokenCarriesEnvSecret: withTokenText.includes("LORE_INGEST_TOKEN"),
      withTokenCarriesValue: withTokenText.includes(STORED_TOKEN),
      withoutTokenCarriesGitConfig:
        withoutTokenText.includes("lore.ingest-token"),
      withoutTokenCarriesEnvSecret:
        withoutTokenText.includes("LORE_INGEST_TOKEN"),
      withoutTokenCarriesPlaceholder: withoutTokenText.includes("<token>"),
    }).toEqual({
      withTokenCarriesGitConfig: false,
      withTokenCarriesEnvSecret: false,
      withTokenCarriesValue: false,
      withoutTokenCarriesGitConfig: false,
      withoutTokenCarriesEnvSecret: false,
      withoutTokenCarriesPlaceholder: false,
    });
  });

  it("submits Platform settings updates without sending ingest_token to PUT /api/settings", async () => {
    settingsRows = [{ key: "api_url", value: API_URL }];
    const pageElement = (await SettingsPage({
      searchParams: Promise.resolve({}),
    })) as ReactElement<{ saveSettings: (fd: FormData) => Promise<void> }>;
    const formData = new FormData();

    formData.set("api_url", "https://updated.lore.example.com");
    await pageElement.props.saveSettings(formData);

    expect(recordedPuts).toEqual([
      {
        entries: [
          { key: "api_url", value: "https://updated.lore.example.com" },
        ],
      },
    ]);
  });
});

async function renderSettingsPage() {
  const pageElement = await SettingsPage({
    searchParams: Promise.resolve({}),
  });

  return render(<ThemeProvider>{pageElement}</ThemeProvider>);
}

async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

  if (req.method === "PUT" && pathname === "/api/settings") {
    await recordSettingsPut(req, res);

    return;
  }

  if (pathname === "/api/settings") {
    sendJson(res, 200, {
      settings: settingsRows,
      repo_count: 1,
      pack_sync: null,
    });

    return;
  }

  sendStaticResponse(pathname, res);
}

async function recordSettingsPut(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const raw = await readRequestBody(req);

  recordedPuts.push(
    JSON.parse(raw) as { entries: Array<{ key: string; value: string }> },
  );
  sendJson(res, 200, { ok: true });
}

function sendStaticResponse(pathname: string, res: ServerResponse): void {
  const staticResponses: Record<string, { status: number; body: unknown }> = {
    "/api/task-stats": { status: 200, body: { total: 0, today: 0 } },
    "/api/github/installations": { status: 200, body: [] },
    "/api/github/app-health": {
      status: 200,
      body: { checked: false, missing_permissions: [], webhook_url_set: null },
    },
    "/api/pack": { status: 404, body: { error: "not found" } },
  };
  const matched = staticResponses[pathname];

  if (matched) {
    sendJson(res, matched.status, matched.body);

    return;
  }

  sendJson(res, 404, { error: "not found" });
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function installMatchMedia(): void {
  const mediaQueryList = {
    matches: false,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, "matchMedia", {
    value: vi.fn(() => mediaQueryList),
    configurable: true,
    writable: true,
  });
}
