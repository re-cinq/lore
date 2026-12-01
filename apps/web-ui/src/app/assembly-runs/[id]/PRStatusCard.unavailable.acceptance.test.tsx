// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PRStatusCard from "./PRStatusCard";
import type { AssemblyRun } from "@/lib/assembly-runs";
import type { PRDetails } from "@/lib/github";

const baseRun: Pick<AssemblyRun, "taskId" | "prUrl" | "prNumber"> = {
  taskId: "task-1",
  prUrl: "https://github.com/re-cinq/lore/pull/42",
  prNumber: 42,
};

const samplePrDetails: PRDetails = {
  number: 42,
  title: "Add PR status card",
  state: "open",
  draft: false,
  merged: false,
  mergeable: true,
  html_url: "https://github.com/re-cinq/lore/pull/42",
  checks: [{ name: "lint", status: "completed", conclusion: "success" }],
  reviews: [
    {
      user: "alice",
      state: "APPROVED",
      submitted_at: "2026-09-09T10:10:00.000Z",
    },
  ],
  computed_status: "approved",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PRStatusCard unavailable fallback", () => {
  it('shows "Status unavailable" with the fallback PR link when pr-status answers 500 or rejects', async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({ error: "GitHub unavailable" }, { status: 500 }),
    });
    const firstRender = render(<PRStatusCard run={baseRun} />);
    const firstState = await readUnavailableCard(firstRender.container);

    expect(firstState).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
    });

    cleanup();
    stubTaskFetch({
      "task-1": () => {
        throw new TypeError("network down");
      },
    });
    const secondRender = render(<PRStatusCard run={baseRun} />);
    const secondState = await readUnavailableCard(secondRender.container);

    expect(secondState).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
    });
  });

  it('shows "Status unavailable" with the fallback PR link when pr-status returns malformed JSON or times out', async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({
          computed_status: "approved",
          html_url: baseRun.prUrl,
          checks: "not-an-array",
        }),
    });
    const malformedRender = render(<PRStatusCard run={baseRun} />);
    const malformedState = await readUnavailableCard(malformedRender.container);

    expect(malformedState).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
    });

    cleanup();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = stubTaskFetch({
      "task-1": () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    });
    const timeoutRender = render(<PRStatusCard run={baseRun} />);
    const timeoutState = await readUnavailableCard(timeoutRender.container);

    expect({
      ...timeoutState,
      timeoutMs: timeoutSpy.mock.calls.map((args) => args[0]),
      passedAbortSignal:
        prStatusSignal(fetchMock.mock.calls) instanceof AbortSignal,
    }).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
      timeoutMs: [15_000],
      passedAbortSignal: true,
    });
  });

  it("shows #prNumber fallback text when prUrl is null, and renders nothing when taskId or PR metadata is absent", async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({ error: "GitHub unavailable" }, { status: 500 }),
    });
    const numberOnlyRender = render(
      <PRStatusCard run={{ ...baseRun, prUrl: null }} />,
    );
    const unavailable = await screen.findByText(/Status unavailable/i);

    expect({
      hasUnavailableText: Boolean(unavailable),
      hasPrNumberText: (numberOnlyRender.container.textContent ?? "").includes(
        "#42",
      ),
      anchorCount: numberOnlyRender.container.querySelectorAll("a").length,
    }).toEqual({
      hasUnavailableText: true,
      hasPrNumberText: true,
      anchorCount: 0,
    });

    cleanup();
    const fetchMock = stubTaskFetch({});
    const withoutTask = render(
      <PRStatusCard run={{ ...baseRun, taskId: null }} />,
    );
    const withoutPr = render(
      <PRStatusCard run={{ ...baseRun, prUrl: null, prNumber: null }} />,
    );

    await settle();

    expect({
      fetchCalls: fetchMock.mock.calls.length,
      withoutTaskHtml: withoutTask.container.innerHTML,
      withoutPrHtml: withoutPr.container.innerHTML,
    }).toEqual({
      fetchCalls: 0,
      withoutTaskHtml: "",
      withoutPrHtml: "",
    });
  });

  it("resets unavailable and loaded PR state cleanly when taskId changes", async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({ error: "GitHub unavailable" }, { status: 500 }),
      "task-2": () => Response.json(samplePrDetails),
      "task-3": () => Response.json({ error: "Down again" }, { status: 502 }),
    });

    const { rerender } = render(<PRStatusCard run={baseRun} />);

    await screen.findByText(/Status unavailable/i);

    rerender(<PRStatusCard run={{ ...baseRun, taskId: "task-2" }} />);
    await screen.findByText("approved");

    expect(screen.queryByText(/Status unavailable/i)).toBeNull();

    rerender(<PRStatusCard run={{ ...baseRun, taskId: "task-3" }} />);
    await screen.findByText(/Status unavailable/i);

    expect(screen.queryByText("approved")).toBeNull();
  });
});

describe("PRStatusCard refuses upstream answers that are not PR details", () => {
  it('shows "Status unavailable" when pr-status answers a non-OK status whose body is shaped like PR details', async () => {
    stubTaskFetch({
      "task-1": () => Response.json(samplePrDetails, { status: 502 }),
    });
    const view = render(<PRStatusCard run={baseRun} />);
    const state = await readUnavailableCard(view.container);

    expect({ ...state, showsDetails: screen.queryByText("approved") }).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
      showsDetails: null,
    });
  });

  it('shows "Status unavailable" when pr-status answers 200 with a body that is not JSON', async () => {
    stubTaskFetch({
      "task-1": () =>
        new Response("<html>gateway error</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });
    const view = render(<PRStatusCard run={baseRun} />);
    const state = await readUnavailableCard(view.container);

    expect(state).toEqual({
      hasUnavailableText: true,
      prHref: baseRun.prUrl,
      prLabel: "#42",
    });
  });

  it("ignores a late pr-status answer for a previous taskId after the run switches task", async () => {
    let releaseTask1: (r: Response) => void = () => {};
    const task1Answer = new Promise<Response>((resolve) => {
      releaseTask1 = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | Request | URL) => {
        const url = String(input);

        if (url === "/api/tasks/task-1/pr-status") {
          return task1Answer;
        }

        return Response.json({ error: "GitHub unavailable" }, { status: 500 });
      }),
    );

    const { rerender } = render(<PRStatusCard run={baseRun} />);

    rerender(<PRStatusCard run={{ ...baseRun, taskId: "task-2" }} />);
    await screen.findByText(/Status unavailable/i);

    releaseTask1(Response.json(samplePrDetails));
    await settle();

    expect({
      unavailable: Boolean(screen.queryByText(/Status unavailable/i)),
      staleDetails: screen.queryByText("approved"),
    }).toEqual({ unavailable: true, staleDetails: null });
  });

  it("labels the fallback link with '#42' when both prUrl and prNumber are set", async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({ error: "GitHub unavailable" }, { status: 500 }),
    });
    const { container } = render(<PRStatusCard run={baseRun} />);

    await screen.findByText(/Status unavailable/i);

    expect(
      container.querySelector(`a[href="${baseRun.prUrl}"]`)?.textContent,
    ).toBe("#42");
  });

  it("labels the fallback link with the PR URL, with no '#', when prNumber is null", async () => {
    stubTaskFetch({
      "task-1": () =>
        Response.json({ error: "GitHub unavailable" }, { status: 500 }),
    });
    const { container } = render(
      <PRStatusCard run={{ ...baseRun, prNumber: null }} />,
    );

    await screen.findByText(/Status unavailable/i);

    expect(
      container.querySelector(`a[href="${baseRun.prUrl}"]`)?.textContent,
    ).toBe(baseRun.prUrl);
  });

  it("fetches pr-status once per page load, not again ten minutes later, and again on the next load", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = stubTaskFetch({
      "task-1": () => Response.json(samplePrDetails),
    });

    render(<PRStatusCard run={baseRun} />);
    await screen.findByText("approved");

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const callsWhileOpen = fetchMock.mock.calls.length;

    cleanup();
    render(<PRStatusCard run={baseRun} />);
    await screen.findByText("approved");
    vi.useRealTimers();

    expect({
      callsWhileOpen,
      callsAfterReload: fetchMock.mock.calls.length,
    }).toEqual({ callsWhileOpen: 1, callsAfterReload: 2 });
  });
});

async function readUnavailableCard(container: HTMLElement) {
  const unavailable = await screen.findByText(/Status unavailable/i);
  const anchor = container.querySelector(`a[href="${baseRun.prUrl}"]`);

  return {
    hasUnavailableText: Boolean(unavailable),
    prHref: anchor?.getAttribute("href") ?? null,
    prLabel: anchor?.textContent ?? null,
  };
}

function stubTaskFetch(handlers: Record<string, () => Response>) {
  const fetchMock = vi.fn(
    async (input: string | Request | URL, _init?: RequestInit) => {
      const url = String(input);
      const match = /^\/api\/tasks\/([^/]+)\/pr-status$/.exec(url);

      if (match && match[1] in handlers) {
        return handlers[match[1]]();
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    },
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

function prStatusSignal(
  calls: ReadonlyArray<readonly [unknown, (RequestInit | undefined)?]>,
) {
  const call = calls.find((args) => String(args[0]).includes("/pr-status"));

  return call?.[1]?.signal;
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
