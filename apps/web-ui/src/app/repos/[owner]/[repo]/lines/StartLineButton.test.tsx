// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import StartLineButton from "./StartLineButton";
import { liveRequestsFrom } from "@/lib/live-socket/answering-socket";

const push = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  push.mockClear();
});

function answering(status: number, body: object) {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));

  liveRequestsFrom(fetchMock);

  return fetchMock;
}

async function clickStart() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
  });
}

describe("StartLineButton", () => {
  it("asks over the live socket to start triage-experiment of acme/widgets and opens the run it answers", async () => {
    const fetchMock = answering(201, { run_id: "run-7" });

    render(<StartLineButton repo="acme/widgets" line="triage-experiment" />);
    await clickStart();

    expect({
      url: fetchMock.mock.calls[0][0],
      method: fetchMock.mock.calls[0][1].method,
      opened: push.mock.calls,
    }).toEqual({
      url: "/api/repos/acme/widgets/lines/triage-experiment/start",
      method: "POST",
      opened: [["/assembly-runs/run-7"]],
    });
  });

  it("shows pending and sends one request however often it is clicked while the floor has not answered", async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));

    liveRequestsFrom(fetchMock);
    render(<StartLineButton repo="acme/widgets" line="triage-experiment" />);
    await clickStart();
    const pending = screen.getByRole("button", { name: "Starting…" });

    await act(async () => {
      fireEvent.click(pending);
    });

    expect({
      disabled: (pending as HTMLButtonElement).disabled,
      requests: fetchMock.mock.calls.length,
    }).toEqual({ disabled: true, requests: 1 });
  });

  it("shows the refusal beside the button and navigates nowhere on a 404", async () => {
    answering(404, { error: "acme/widgets has no line triage-experiment" });

    render(<StartLineButton repo="acme/widgets" line="triage-experiment" />);
    await clickStart();

    expect({
      shown: screen.getByText("acme/widgets has no line triage-experiment")
        .textContent,
      opened: push.mock.calls.length,
    }).toEqual({
      shown: "acme/widgets has no line triage-experiment",
      opened: 0,
    });
  });

  it("reads a refusal with no message as the status it came with", async () => {
    answering(502, {});

    render(<StartLineButton repo="acme/widgets" line="triage-experiment" />);
    await clickStart();

    expect(screen.getByText("start failed (502)")).toBeInTheDocument();
  });
});
