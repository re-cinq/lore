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
  vi,
} from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import SettingsPage from "./page";

interface AppHealthPayload {
  checked: boolean;
  missing_permissions: string[];
  webhook_url_set: boolean | null;
}

const ORIGINAL_ENV = { ...process.env };
let currentAppHealth: AppHealthPayload = {
  checked: false,
  missing_permissions: [],
  webhook_url_set: null,
};
let appHealthStatus = 200;
let apiServer: ReturnType<typeof createServer>;
let apiBaseUrl: string;

beforeAll(async () => {
  apiServer = createServer(handleSettingsApiRequest);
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
  appHealthStatus = 200;
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Settings page displays missing GitHub App permissions and webhook config (FR-146)", () => {
  it("renders a line for each missing permission and the missing webhook address when lore-api reports them", async () => {
    currentAppHealth = {
      checked: true,
      missing_permissions: ["members", "secrets"],
      webhook_url_set: false,
    };

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });

    expect(githubSection).toHaveTextContent(
      /The App lacks the permission [`']?members[`']?/,
    );
    expect(githubSection).toHaveTextContent(
      /The App lacks the permission [`']?secrets[`']?/,
    );
    expect(githubSection).toHaveTextContent("The App has no webhook address");
  });

  it("renders no missing-permission or webhook warnings when all required settings are present", async () => {
    currentAppHealth = {
      checked: true,
      missing_permissions: [],
      webhook_url_set: true,
    };

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });

    expect(githubSection).not.toHaveTextContent("The App lacks the permission");
    expect(githubSection).not.toHaveTextContent(
      "The App has no webhook address",
    );
  });

  it("renders no missing-permission or webhook warnings when checked is false or webhook_url_set is unknown", async () => {
    currentAppHealth = {
      checked: false,
      missing_permissions: ["members"],
      webhook_url_set: false,
    };

    await renderSettingsPage();
    const uncheckedSection = screen.getByRole("region", { name: "GitHub" });

    expect({
      uncheckedMissingPermission: uncheckedSection.textContent?.includes(
        "The App lacks the permission",
      ),
      uncheckedMissingWebhook: uncheckedSection.textContent?.includes(
        "The App has no webhook address",
      ),
    }).toEqual({
      uncheckedMissingPermission: false,
      uncheckedMissingWebhook: false,
    });

    cleanup();
    currentAppHealth = {
      checked: true,
      missing_permissions: [],
      webhook_url_set: null,
    };

    await renderSettingsPage();
    const unknownWebhookSection = screen.getByRole("region", {
      name: "GitHub",
    });

    expect(unknownWebhookSection).not.toHaveTextContent(
      "The App has no webhook address",
    );
  });
});

describe("Settings page when lore-api cannot answer the App health read (FR-146)", () => {
  it("renders the GitHub section with no missing-setting warnings when lore-api answers the health read with an error", async () => {
    appHealthStatus = 500;
    currentAppHealth = {
      checked: true,
      missing_permissions: ["members"],
      webhook_url_set: false,
    };

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });

    expect(githubSection).not.toHaveTextContent("The App lacks the permission");
    expect(githubSection).not.toHaveTextContent(
      "The App has no webhook address",
    );
  });
});

async function renderSettingsPage(): Promise<void> {
  const pageElement = await SettingsPage({
    searchParams: Promise.resolve({}),
  });

  render(<ThemeProvider>{pageElement}</ThemeProvider>);
}

function handleSettingsApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

  if (pathname === "/api/github/app-health") {
    sendJson(res, appHealthStatus, currentAppHealth);

    return;
  }

  const staticResponses: Record<string, { status: number; body: unknown }> = {
    "/api/settings": {
      status: 200,
      body: { settings: [], repo_count: 0, pack_sync: null },
    },
    "/api/task-stats": { status: 200, body: { total: 0, today: 0 } },
    "/api/github/installations": { status: 200, body: [] },
    "/api/pack": { status: 404, body: { error: "not found" } },
  };
  const matched = staticResponses[pathname];

  if (matched) {
    sendJson(res, matched.status, matched.body);

    return;
  }

  sendJson(res, 404, { error: "not found" });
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
