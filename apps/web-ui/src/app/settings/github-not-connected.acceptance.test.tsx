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
import { cleanup, render, screen, within } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import SettingsPage from "./page";

interface AppHealthPayload {
  checked: boolean;
  missing_permissions: string[];
  webhook_url_set: boolean | null;
}

type InstallationEntry =
  | {
      installation_id: string;
      account_login: string;
      account_type: "Organization" | "User";
      repository_selection: "all" | "selected";
      suspended_at: string | null;
      installed_at: string;
      updated_at: string;
      connection_state: "connected" | "suspended";
    }
  | {
      account_login: string;
      connection_state: "not_connected";
    };

const ORIGINAL_ENV = { ...process.env };
let currentInstallations: InstallationEntry[] = [];
let currentInstallationsStatus = 200;
let currentAppHealth: AppHealthPayload = {
  checked: false,
  missing_permissions: [],
  webhook_url_set: null,
};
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
  process.env = {
    ...ORIGINAL_ENV,
    LORE_API_URL: apiBaseUrl,
    GITHUB_APP_SLUG: "lore-agent",
  };
  currentInstallations = [];
  currentInstallationsStatus = 200;
  currentAppHealth = {
    checked: false,
    missing_permissions: [],
    webhook_url_set: null,
  };
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Settings GitHub section lists connected, suspended, and not-connected allowlisted organizations (FR-595)", () => {
  it("lists every organization returned by GET /api/github/installations with its connected, suspended, or not connected state and sketch m-ui-1 annotations", async () => {
    currentInstallations = [
      {
        installation_id: "81111111",
        account_login: "acme-corp",
        account_type: "Organization",
        repository_selection: "all",
        suspended_at: null,
        installed_at: "2026-09-10T20:00:00.000Z",
        updated_at: "2026-09-10T20:00:00.000Z",
        connection_state: "connected",
      },
      {
        installation_id: "83333333",
        account_login: "labs-sandbox",
        account_type: "Organization",
        repository_selection: "selected",
        suspended_at: "2026-11-20T10:00:00.000Z",
        installed_at: "2026-09-10T20:00:00.000Z",
        updated_at: "2026-11-20T10:00:00.000Z",
        connection_state: "suspended",
      },
      {
        account_login: "pending-org",
        connection_state: "not_connected",
      },
      {
        account_login: "sandbox-next",
        connection_state: "not_connected",
      },
    ];
    currentAppHealth = {
      checked: true,
      missing_permissions: [],
      webhook_url_set: true,
    };

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });
    const rowTexts = within(githubSection)
      .getAllByRole("listitem")
      .map((row) => row.textContent ?? "");

    expect(rowTexts).toEqual([
      expect.stringMatching(
        /acme-corp\s*Organization · all repos · Members \(read\) verified\s*(Installed|Connected)/,
      ),
      expect.stringMatching(
        /labs-sandbox\s*Organization · selected repos · (skipped while suspended|(paused|stopped acting).*suspended)\s*Suspended/i,
      ),
      "pending-orgNot connected",
      "sandbox-nextNot connected",
    ]);
  });

  it("lists allowlisted not-connected organizations instead of the empty prompt when no organization has an installation yet", async () => {
    currentInstallations = [
      {
        account_login: "pending-org",
        connection_state: "not_connected",
      },
    ];

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });
    const rowTexts = within(githubSection)
      .getAllByRole("listitem")
      .map((row) => row.textContent ?? "");

    expect(rowTexts).toEqual(["pending-orgNot connected"]);
    expect(githubSection).not.toHaveTextContent(
      "Lore is not connected to any GitHub account yet.",
    );
    expect(within(githubSection).getByRole("link")).toHaveAttribute(
      "href",
      "https://github.com/apps/lore-agent/installations/new",
    );
  });

  it("shows no organization as connected when GET /api/github/installations fails", async () => {
    currentInstallations = [
      {
        installation_id: "101",
        account_login: "should-not-show",
        account_type: "Organization",
        repository_selection: "all",
        suspended_at: null,
        installed_at: "2026-11-01T00:00:00Z",
        updated_at: "2026-11-01T00:00:00Z",
        connection_state: "connected",
      },
    ];
    currentInstallationsStatus = 500;

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });

    expect(githubSection).not.toHaveTextContent("should-not-show");
    expect(githubSection).not.toHaveTextContent("Installed");
    expect(within(githubSection).queryAllByRole("listitem")).toEqual([]);
  });

  it("never shows an entry without an installation id as Installed, whatever connection_state it claims", async () => {
    currentInstallations = [
      {
        account_login: "claims-connected-org",
        connection_state: "connected",
      } as unknown as InstallationEntry,
    ];

    await renderSettingsPage();
    const githubSection = screen.getByRole("region", { name: "GitHub" });
    const [row] = within(githubSection).getAllByRole("listitem");

    expect(row).toHaveTextContent(/^claims-connected-orgNot connected$/);
    expect(row).not.toHaveTextContent(/Installed|Members \(read\) verified/);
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

  if (pathname === "/api/github/installations") {
    sendJson(res, currentInstallationsStatus, currentInstallations);

    return;
  }

  if (pathname === "/api/github/app-health") {
    sendJson(res, 200, currentAppHealth);

    return;
  }

  const staticResponses: Record<string, { status: number; body: unknown }> = {
    "/api/settings": {
      status: 200,
      body: { settings: [], repo_count: 0, pack_sync: null },
    },
    "/api/task-stats": { status: 200, body: { total: 0, today: 0 } },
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
