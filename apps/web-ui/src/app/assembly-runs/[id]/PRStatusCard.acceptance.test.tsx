// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import RunLiveShell from "./RunLiveShell";
import type { AssemblyRun } from "@/lib/assembly-runs";
import type { PRDetails } from "@/lib/github";
import { implementationDefinition } from "@/lib/definition-fixtures";
import { LiveSocketProvider } from "@/lib/live-socket/LiveSocketProvider";
import { FakeWebSocket } from "@/lib/live-socket/fake-web-socket";
import { answeringSocketFrom } from "@/lib/live-socket/answering-socket";

const baseRun: AssemblyRun = {
  id: "run-1",
  blueprintName: "implementation",
  graph: null,
  taskId: "task-1",
  repo: "re-cinq/lore",
  branch: "feat/pr-visibility",
  status: "running",
  outcome: null,
  reason: null,
  createdAt: "2026-09-09T10:00:00.000Z",
  startedAt: "2026-09-09T10:00:05.000Z",
  durationSeconds: null,
  prUrl: "https://github.com/re-cinq/lore/pull/42",
  prNumber: 42,
  issueUrl: null,
  issueNumber: null,
  createdBy: null,
  costUsd: null,
};

const samplePrDetails: PRDetails = {
  number: 42,
  title: "Add PR status card",
  state: "open",
  draft: false,
  merged: false,
  mergeable: true,
  html_url: "https://github.com/re-cinq/lore/pull/42",
  checks: [
    { name: "lint", status: "completed", conclusion: "success" },
    { name: "unit-tests", status: "completed", conclusion: "success" },
    { name: "e2e", status: "completed", conclusion: "failure" },
  ],
  reviews: [
    {
      user: "alice",
      state: "APPROVED",
      submitted_at: "2026-09-09T10:10:00.000Z",
    },
    {
      user: "bob",
      state: "CHANGES_REQUESTED",
      submitted_at: "2026-09-09T10:15:00.000Z",
    },
  ],
  computed_status: "changes-requested",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PRStatusCard on run detail view", () => {
  it("fetches /api/tasks/task-1/pr-status on mount and renders PRStatusBadge and PR link when taskId and PR are set, and renders nothing when absent", async () => {
    const fetchMock = stubPrStatusFetch(samplePrDetails);

    renderRunShell(baseRun);

    await waitFor(() => {
      expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
    });

    const badge = await screen.findByText("changes-requested");
    const card = badge.closest(".spec-card") ?? badge.parentElement;

    expect({
      pillClass: badge.className,
      pillColor: badge.style.getPropertyValue("--pill-color"),
      prHref:
        card
          ?.querySelector(`a[href="${samplePrDetails.html_url}"]`)
          ?.getAttribute("href") ?? null,
    }).toEqual({
      pillClass: "status-pill",
      pillColor: "var(--warning)",
      prHref: samplePrDetails.html_url,
    });

    cleanup();

    const withoutPr = renderRunShell({
      ...baseRun,
      prUrl: null,
      prNumber: null,
    });
    const withoutTask = renderRunShell({
      ...baseRun,
      taskId: null,
    });

    expect({
      urlsAfterMissing: prStatusUrls(fetchMock),
      pillWithoutPr: withoutPr.container.querySelector(".status-pill"),
      pillWithoutTask: withoutTask.container.querySelector(".status-pill"),
    }).toEqual({
      urlsAfterMissing: ["/api/tasks/task-1/pr-status"],
      pillWithoutPr: null,
      pillWithoutTask: null,
    });
  });

  it("renders check pass/fail counts and individual check statuses from details.checks without going to GitHub", async () => {
    stubPrStatusFetch(samplePrDetails);

    renderRunShell(baseRun);

    const badge = await screen.findByText("changes-requested");
    const cardText =
      (badge.closest(".spec-card") ?? badge.parentElement)?.textContent ?? "";

    expect(cardText).toMatch(/(?:\b2\b.*pass|pass.*\b2\b)/i);
    expect(cardText).toMatch(/(?:\b1\b.*fail|fail.*\b1\b)/i);
    expect({
      hasLint: cardText.includes("lint"),
      hasUnitTests: cardText.includes("unit-tests"),
      hasE2e: cardText.includes("e2e"),
    }).toEqual({
      hasLint: true,
      hasUnitTests: true,
      hasE2e: true,
    });
  });

  it("renders review verdicts naming who approved and who requested changes", async () => {
    stubPrStatusFetch(samplePrDetails);

    renderRunShell(baseRun);

    const badge = await screen.findByText("changes-requested");
    const cardText =
      (badge.closest(".spec-card") ?? badge.parentElement)?.textContent ?? "";

    expect(cardText).toMatch(/approved[\s\S]*alice|alice[\s\S]*approved/i);
    expect(cardText).toMatch(
      /(?:changes[- ]requested|requested[- ]changes)[\s\S]*bob|bob[\s\S]*(?:changes[- ]requested|requested[- ]changes)/i,
    );
  });

  it("shows a check without a conclusion by its status and counts it as neither passing nor failing", async () => {
    stubPrStatusFetch({
      ...samplePrDetails,
      checks: [
        { name: "lint", status: "completed", conclusion: "success" },
        { name: "build", status: "in_progress", conclusion: null },
      ],
    });

    renderRunShell(baseRun);

    const badge = await screen.findByText("changes-requested");
    const cardText =
      (badge.closest(".spec-card") ?? badge.parentElement)?.textContent ?? "";

    expect(cardText).toContain("Checks: 1 passing, 0 failing");
    expect(cardText).toContain("build: in_progress");
  });

  it("does not list reviews that are neither approvals nor change requests", async () => {
    stubPrStatusFetch({
      ...samplePrDetails,
      reviews: [
        ...samplePrDetails.reviews,
        {
          user: "carol",
          state: "COMMENTED",
          submitted_at: "2026-09-09T10:20:00.000Z",
        },
      ],
    });

    renderRunShell(baseRun);

    const badge = await screen.findByText("changes-requested");
    const cardText =
      (badge.closest(".spec-card") ?? badge.parentElement)?.textContent ?? "";

    expect(cardText).toContain("alice");
    expect(cardText).not.toContain("carol");
  });

  it("fetches and shows the card when the run has a PR number but no PR URL", async () => {
    const fetchMock = stubPrStatusFetch(samplePrDetails);

    renderRunShell({ ...baseRun, prUrl: null });

    await screen.findByText("changes-requested");

    expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
  });
});

describe("PRStatusCard when the pr-status upstream does not answer with PR details", () => {
  it("shows Status unavailable instead of PR details when the pr-status route answers 500 with an error body", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: "GitHub unavailable" }, { status: 500 }),
    );

    vi.stubGlobal("fetch", fetchMock);

    renderRunShell(baseRun);

    await waitFor(() => {
      expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
    });
    await settle();

    expect(prCardShown()).toEqual({
      runPageStillRendered: true,
      pill: false,
      title: true,
      checksSummary: false,
    });
  });

  it("shows Status unavailable instead of PR details when the pr-status fetch rejects", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("network down");
    });

    vi.stubGlobal("fetch", fetchMock);

    renderRunShell(baseRun);

    await waitFor(() => {
      expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
    });
    await settle();

    expect(prCardShown()).toEqual({
      runPageStillRendered: true,
      pill: false,
      title: true,
      checksSummary: false,
    });
  });

  it("shows Status unavailable instead of PR details when the pr-status body is not PR details (no checks or reviews arrays)", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        computed_status: "approved",
        html_url: "https://github.com/re-cinq/lore/pull/42",
        checks: "not-an-array",
      }),
    );

    vi.stubGlobal("fetch", fetchMock);

    renderRunShell(baseRun);

    await waitFor(() => {
      expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
    });
    await settle();

    expect(prCardShown()).toEqual({
      runPageStillRendered: true,
      pill: false,
      title: true,
      checksSummary: false,
    });
  });

  it("passes an abort signal to the pr-status request and shows Status unavailable instead of PR details when it times out", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn(
      async (_input: string | Request | URL, _init?: RequestInit) => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    );

    vi.stubGlobal("fetch", fetchMock);

    renderRunShell(baseRun);

    await waitFor(() => {
      expect(prStatusUrls(fetchMock)).toEqual(["/api/tasks/task-1/pr-status"]);
    });
    await settle();

    expect({
      timeoutMs: timeoutSpy.mock.calls.map((args) => args[0]),
      passedTimeoutSignal:
        prStatusSignal(fetchMock.mock.calls) instanceof AbortSignal &&
        prStatusSignal(fetchMock.mock.calls) ===
          timeoutSpy.mock.results[0]?.value,
      card: prCardShown(),
    }).toEqual({
      timeoutMs: [15_000],
      passedTimeoutSignal: true,
      card: {
        runPageStillRendered: true,
        pill: false,
        title: true,
        checksSummary: false,
      },
    });
  });
});

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function prCardShown() {
  return {
    runPageStillRendered:
      screen.queryByRole("heading", { name: "implementation", level: 1 }) !==
      null,
    pill: screen.queryByText("approved") !== null,
    title: screen.queryByText("Pull request") !== null,
    checksSummary: screen.queryByText(/^Checks:/) !== null,
  };
}

function prStatusSignal(
  calls: ReadonlyArray<readonly [unknown, (RequestInit | undefined)?]>,
) {
  const call = calls.find((args) => String(args[0]).includes("/pr-status"));

  return call?.[1]?.signal;
}

function renderRunShell(run: AssemblyRun) {
  FakeWebSocket.reset();
  const socket = answeringSocketFrom(async () => Response.json({ events: [] }));

  return render(
    <LiveSocketProvider url="ws://test/api/ws" socket={socket}>
      <RunLiveShell
        run={run}
        nodes={[]}
        definition={implementationDefinition}
        taskEvents={[]}
        llmCalls={[]}
      />
    </LiveSocketProvider>,
  );
}

function stubPrStatusFetch(details: PRDetails) {
  const fetchMock = vi.fn(async (input: string | Request | URL) => {
    if (String(input) === `/api/tasks/${baseRun.taskId}/pr-status`) {
      return new Response(JSON.stringify(details), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  });

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

function prStatusUrls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes("/pr-status"));
}
