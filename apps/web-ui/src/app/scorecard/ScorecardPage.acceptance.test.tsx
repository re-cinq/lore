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
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { GET as getSpendWindow } from "@/app/api/spend-window/route";
import AnalyticsPage from "@/app/analytics/page";
import SpendPage from "@/app/spend/page";
import type { SpendWindow } from "@/app/spend/SpendView";
import type { components } from "@/lib/api/schema";
import { sessionToken } from "@/lib/session-token";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import ScorecardPage from "./page";

interface RecordedRequest {
  method: string;
  pathname: string;
  authorization: string | null;
}

const ACCEPTED_BEARERS = new Set([
  "Bearer session-token",
  "Bearer viewer-token",
]);

const ANALYTICS_OVERVIEW: components["schemas"]["AnalyticsOverview"] = {
  task_summary: { total: 12, succeeded: 10, failed: 1, active: 1 },
  usage_by_task_type: [],
  usage_by_repo: [],
  daily_usage: [],
  latency_stats: [
    {
      tool: "search_memory",
      call_count: 25,
      p50_ms: 10,
      p95_ms: 40,
      p99_ms: 80,
    },
  ],
  job_runs: [],
};

const NO_SPEND_UNITS = {
  count: 0,
  total_usd: 0,
  avg_usd: 0,
  median_usd: 0,
  most: [],
  least: [],
};

const SPEND_WINDOW: SpendWindow = {
  interval: { from: "2025-12-25", to: "2026-01-01" },
  llm: {
    total_usd: 82.5,
    calls: 10,
    input_tokens: 100,
    output_tokens: 200,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    by_blueprint: [],
    by_repo: [],
    by_model: [],
    by_kind: [],
    daily: [],
    by_task_type: [],
    by_cluster: [],
    by_billing_mode: [],
    floor_unavailable: false,
    by_vendor: [],
  },
  billed: {
    available: false,
    total_usd: 0,
    input_tokens: 0,
    output_tokens: 0,
    as_of: null,
    billed_through: null,
    by_model: [],
    daily: [],
    unbilled_usd: 0,
    unbilled_days: 0,
  },
  gcp: {
    available: false,
    total_usd: 0,
    as_of: null,
    billed_through: null,
    by_service: [],
    daily: [],
  },
  compute: {
    rates: { cpu_hour_usd: 0.022, mem_gib_hour_usd: 0.003 },
    assumed_profile: { cpu: "1", memory: "4Gi" },
    pod_hours: [],
    est_total_usd: 0,
  },
  unit_costs: {
    tickets: NO_SPEND_UNITS,
    reviews: { per_pr: NO_SPEND_UNITS, by_line: [], by_model: [] },
    nodes: [],
  },
};

const ORIGINAL_ENV = { ...process.env };
const DEFAULT_SCORECARD = {
  window_days: 30 as const,
  tiles: [
    { id: "quality_gate", status: "live" as const, value: 74 },
    { id: "plan_gate", status: "not_measured" as const },
    { id: "lead_time", status: "not_enough_runs" as const },
  ],
  items: { total: 50, merged: 37 },
};
let recordedRequests: RecordedRequest[] = [];
let scorecardPayload = structuredClone(DEFAULT_SCORECARD);
let apiServer: ReturnType<typeof createServer>;
let apiBaseUrl: string;

vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-01") });

beforeAll(async () => {
  apiServer = createServer(handleApiRequest);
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
  recordedRequests = [];
  scorecardPayload = structuredClone(DEFAULT_SCORECARD);
  vi.mocked(sessionToken).mockResolvedValue("session-token");
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Scorecard page", () => {
  it("loads /api/analytics/scorecard as a read-only page and renders the Scorecard heading, 30-day readable-repos scope, and live tiles with no tab bar", async () => {
    const container = await renderScorecardPage();

    expect({
      requests: recordedRequests,
      heading: screen.getByRole("heading", { level: 1, name: "Scorecard" })
        .textContent,
      scopeVisible: Boolean(
        screen.queryByText("Last 30 days · repositories you can read"),
      ),
      tileValues: readRenderedTileValues(),
      usageTabs: screen.queryByRole("navigation", { name: "Usage views" }),
      writeControls: Array.from(
        container.querySelectorAll(
          "form, button, input, select, textarea, [contenteditable]",
        ),
      ),
    }).toEqual({
      requests: [
        {
          method: "GET",
          pathname: "/api/analytics/scorecard",
          authorization: "Bearer session-token",
        },
      ],
      heading: "Scorecard",
      scopeVisible: true,
      tileValues: [
        { label: "quality_gate", value: "74" },
        { label: "plan_gate", value: "not measured" },
        { label: "lead_time", value: "not enough runs" },
      ],
      usageTabs: null,
      writeControls: [],
    });
  });

  it("leaves the Analytics and Spend pages unchanged with their two-tab UsageHeader and no Scorecard tab or request", async () => {
    const summaries = await openAnalyticsAndSpend();

    expect({
      ...summaries,
      requests: recordedRequests,
    }).toEqual({
      analyticsSummary: {
        heading: "Usage & spend",
        tabs: ["/analytics", "/spend"],
        activeHref: "/analytics",
        latencyToolVisible: true,
      },
      spendSummary: {
        heading: "Usage & spend",
        tabs: ["/analytics", "/spend"],
        activeHref: "/spend",
        spendSectionVisible: true,
        spendStatus: 200,
        spendTotalUsd: 82.5,
      },
      requests: [
        {
          method: "GET",
          pathname: "/api/analytics-overview",
          authorization: "Bearer session-token",
        },
        {
          method: "GET",
          pathname: "/api/analytics/spend-window",
          authorization: "Bearer session-token",
        },
      ],
    });
  });

  it("allows the same signed-in viewer session to open Analytics, Spend, and Scorecard and see live Scorecard updates", async () => {
    vi.mocked(sessionToken).mockResolvedValue("viewer-token");

    const summaries = await openAnalyticsAndSpend();

    await renderScorecardPage();
    const initialTiles = readRenderedTileValues();

    cleanup();
    scorecardPayload = {
      window_days: 30,
      tiles: [
        { id: "quality_gate", status: "live", value: 81 },
        { id: "security_gate", status: "live", value: null },
      ],
      items: { total: 60, merged: 49 },
    };
    await renderScorecardPage();

    expect({
      analyticsHeading: summaries.analyticsSummary.heading,
      spendStatus: summaries.spendSummary.spendStatus,
      initialTiles,
      updatedTiles: readRenderedTileValues(),
      requests: recordedRequests,
    }).toEqual({
      analyticsHeading: "Usage & spend",
      spendStatus: 200,
      initialTiles: [
        { label: "quality_gate", value: "74" },
        { label: "plan_gate", value: "not measured" },
        { label: "lead_time", value: "not enough runs" },
      ],
      updatedTiles: [
        { label: "quality_gate", value: "81" },
        { label: "security_gate", value: "not measured" },
      ],
      requests: [
        {
          method: "GET",
          pathname: "/api/analytics-overview",
          authorization: "Bearer viewer-token",
        },
        {
          method: "GET",
          pathname: "/api/analytics/spend-window",
          authorization: "Bearer viewer-token",
        },
        {
          method: "GET",
          pathname: "/api/analytics/scorecard",
          authorization: "Bearer viewer-token",
        },
        {
          method: "GET",
          pathname: "/api/analytics/scorecard",
          authorization: "Bearer viewer-token",
        },
      ],
    });
  });

  it("renders the Scorecard heading with no tiles when lore-api refuses an unaccepted token", async () => {
    vi.mocked(sessionToken).mockResolvedValue("rejected-token");

    await renderScorecardPage();

    expect({
      heading: screen.getByRole("heading", { level: 1, name: "Scorecard" })
        .textContent,
      tilesSection: screen.queryByRole("region", { name: "Scorecard metrics" }),
      requests: recordedRequests,
    }).toEqual({
      heading: "Scorecard",
      tilesSection: null,
      requests: [
        {
          method: "GET",
          pathname: "/api/analytics/scorecard",
          authorization: "Bearer rejected-token",
        },
      ],
    });
  });
});

async function renderScorecardPage(): Promise<HTMLElement> {
  const pageElement = await ScorecardPage();
  const rendered = render(<ThemeProvider>{pageElement}</ThemeProvider>);

  return rendered.container;
}

async function openAnalyticsAndSpend() {
  const analyticsSummary = await renderAnalyticsSummary();

  cleanup();
  const spendSummary = await renderSpendSummary();

  cleanup();

  return { analyticsSummary, spendSummary };
}

async function renderAnalyticsSummary() {
  const pageElement = await AnalyticsPage();

  render(<ThemeProvider>{pageElement}</ThemeProvider>);

  return {
    ...readUsageHeaderSummary(),
    latencyToolVisible: Boolean(screen.queryByText("search_memory")),
  };
}

async function renderSpendSummary() {
  render(
    <ThemeProvider>
      <SpendPage />
    </ThemeProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const spendResponse = await getSpendWindow(
    new Request(
      "https://lore.example.com/api/spend-window?from=2025-12-25&to=2026-01-01",
    ),
  );
  const spendBody = (await spendResponse.json()) as SpendWindow;

  return {
    ...readUsageHeaderSummary(),
    spendSectionVisible: Boolean(
      screen.queryByRole("region", { name: "Spend for the selected interval" }),
    ),
    spendStatus: spendResponse.status,
    spendTotalUsd: spendBody.llm.total_usd,
  };
}

function readUsageHeaderSummary() {
  const usageNav = screen.getByRole("navigation", { name: "Usage views" });
  const links = within(usageNav).getAllByRole("link");
  const active = links.find(
    (link) => link.getAttribute("aria-current") === "page",
  );

  return {
    heading: screen.getByRole("heading", { level: 1, name: "Usage & spend" })
      .textContent,
    tabs: links.map((link) => link.getAttribute("href")),
    activeHref: active?.getAttribute("href") ?? null,
  };
}

function readRenderedTileValues() {
  const region = screen.getByRole("region", { name: "Scorecard metrics" });
  const spans = Array.from(region.querySelectorAll("span"));
  const pairs: Array<{ label: string | null; value: string | null }> = [];

  for (let index = 0; index < spans.length; index += 2) {
    pairs.push({
      label: spans[index]?.textContent ?? null,
      value: spans[index + 1]?.textContent ?? null,
    });
  }

  return pairs;
}

const ROUTE_PAYLOADS: Record<string, () => unknown> = {
  "/api/analytics/scorecard": () => scorecardPayload,
  "/api/analytics-overview": () => ANALYTICS_OVERVIEW,
  "/api/analytics/spend-window": () => SPEND_WINDOW,
};

function handleApiRequest(req: IncomingMessage, res: ServerResponse): void {
  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const authorization = recordIncomingRequest(req, pathname);

  if (!ACCEPTED_BEARERS.has(authorization ?? "")) {
    sendJson(res, 401, { error: "Unauthorized" });

    return;
  }
  respondToAuthorizedGet(req.method, pathname, res);
}

function recordIncomingRequest(
  req: IncomingMessage,
  pathname: string,
): string | null {
  const authorization = req.headers.authorization ?? null;

  recordedRequests.push({
    method: req.method ?? "GET",
    pathname,
    authorization,
  });

  return authorization;
}

function respondToAuthorizedGet(
  method: string | undefined,
  pathname: string,
  res: ServerResponse,
): void {
  const payloadOf = method === "GET" ? ROUTE_PAYLOADS[pathname] : undefined;

  if (!payloadOf) {
    sendJson(res, 404, { error: "not found" });

    return;
  }
  sendJson(res, 200, payloadOf());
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
