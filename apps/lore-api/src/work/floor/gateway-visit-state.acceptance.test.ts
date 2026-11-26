import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFloorClient,
  serviceToken,
  type FloorClient,
  type VisitView,
} from "@re-cinq/floor-client";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { FLOOR_VISIT } from "./floor-run.fixtures.js";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");

type GatewayVisitStateResult =
  { ok: true } | { ok: false; reason: "visit_ended" };

type CheckGatewayVisitState = (
  visitId: string,
  floor?: Pick<FloorClient, "stationRuns">,
) => Promise<GatewayVisitStateResult>;

afterEach(() => {
  vi.useRealTimers();
});

describe("checkGatewayVisitState", () => {
  it("asks the floor for the visit in sub and refuses done, cancelled, or unknown visits with visit_ended", async () => {
    const checkGatewayVisitState = await loadCheckGatewayVisitState();
    const visits = new Map<string, VisitView>([
      ["visit-open", openVisit("visit-open")],
      [
        "visit-done",
        {
          ...openVisit("visit-done"),
          report: { outcome: "success" },
          finishedAt: "2026-11-26T00:05:00.000Z",
        },
      ],
      [
        "visit-cancelled",
        {
          ...openVisit("visit-cancelled"),
          report: null,
          finishedAt: "2026-11-26T00:05:00.000Z",
        },
      ],
    ]);
    const recorded = recordedFloor((request) =>
      answerVisitGet(request.path, visits),
    );

    const open = await checkGatewayVisitState("visit-open", recorded.floor);
    const done = await checkGatewayVisitState("visit-done", recorded.floor);
    const cancelled = await checkGatewayVisitState(
      "visit-cancelled",
      recorded.floor,
    );
    const unknown = await checkGatewayVisitState(
      "visit-unknown",
      recorded.floor,
    );

    expect({
      open,
      done,
      cancelled,
      unknown,
      paths: recorded.requests.map((request) => request.path),
    }).toEqual({
      open: { ok: true },
      done: { ok: false, reason: "visit_ended" },
      cancelled: { ok: false, reason: "visit_ended" },
      unknown: { ok: false, reason: "visit_ended" },
      paths: [
        "/station-runs/visit-open",
        "/station-runs/visit-done",
        "/station-runs/visit-cancelled",
        "/station-runs/visit-unknown",
      ],
    });
  });

  it("caches an open visit answer per visitId for at most 30 seconds before refusing a finished visit", async () => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    const checkGatewayVisitState = await loadCheckGatewayVisitState();
    const visits = new Map<string, VisitView>([
      ["visit-1", openVisit("visit-1")],
      ["visit-2", openVisit("visit-2")],
    ]);
    const recorded = recordedFloor((request) =>
      answerVisitGet(request.path, visits),
    );

    const initialVisitOne = await checkGatewayVisitState(
      "visit-1",
      recorded.floor,
    );

    expect(initialVisitOne).toEqual({ ok: true });

    visits.set("visit-1", {
      ...openVisit("visit-1"),
      report: { outcome: "success" },
      finishedAt: "2026-11-26T00:00:10.000Z",
    });

    vi.setSystemTime(BASE_NOW_MS + 29_000);
    const cachedVisitOne = await checkGatewayVisitState(
      "visit-1",
      recorded.floor,
    );
    const separateVisitTwo = await checkGatewayVisitState(
      "visit-2",
      recorded.floor,
    );

    vi.setSystemTime(BASE_NOW_MS + 30_001);
    const expiredVisitOne = await checkGatewayVisitState(
      "visit-1",
      recorded.floor,
    );

    expect({
      cachedVisitOne,
      separateVisitTwo,
      expiredVisitOne,
      paths: recorded.requests.map((request) => request.path),
    }).toEqual({
      cachedVisitOne: { ok: true },
      separateVisitTwo: { ok: true },
      expiredVisitOne: { ok: false, reason: "visit_ended" },
      paths: [
        "/station-runs/visit-1",
        "/station-runs/visit-2",
        "/station-runs/visit-1",
      ],
    });
  });

  it("refuses immediately with visit_ended when the floor is unreachable, errors, or times out, without trusting stale open state", async () => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    const checkGatewayVisitState = await loadCheckGatewayVisitState();
    let mode: "ok" | "server-error" | "network-error" = "server-error";
    const visits = new Map<string, VisitView>([
      ["visit-stale", openVisit("visit-stale")],
    ]);
    const outageFloor = recordedFloor((request) => {
      enforceTrue(mode !== "network-error", Error, "ECONNREFUSED");

      if (mode === "server-error") {
        return new Response("service unavailable", { status: 503 });
      }

      return answerVisitGet(request.path, visits);
    });

    const coldServerError = await checkGatewayVisitState(
      "visit-server-error",
      outageFloor.floor,
    );

    mode = "network-error";
    const coldNetworkError = await checkGatewayVisitState(
      "visit-network-error",
      outageFloor.floor,
    );

    const timeoutFloor = createFloorClient({
      url: "http://floor.test",
      token: serviceToken("test-token"),
      timeoutMs: 20,
      fetchFn: ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        })) as typeof fetch,
    });
    const coldTimeout = await checkGatewayVisitState(
      "visit-timeout",
      timeoutFloor,
    );

    expect({ coldServerError, coldNetworkError, coldTimeout }).toEqual({
      coldServerError: { ok: false, reason: "visit_ended" },
      coldNetworkError: { ok: false, reason: "visit_ended" },
      coldTimeout: { ok: false, reason: "visit_ended" },
    });

    mode = "ok";
    const initialStaleOpen = await checkGatewayVisitState(
      "visit-stale",
      outageFloor.floor,
    );

    mode = "server-error";
    vi.setSystemTime(BASE_NOW_MS + 30_001);
    const staleDuringOutage = await checkGatewayVisitState(
      "visit-stale",
      outageFloor.floor,
    );

    expect({ initialStaleOpen, staleDuringOutage }).toEqual({
      initialStaleOpen: { ok: true },
      staleDuringOutage: { ok: false, reason: "visit_ended" },
    });
  });
});

async function loadCheckGatewayVisitState(): Promise<CheckGatewayVisitState> {
  const mod = await import("./gateway-visit-state.js");

  return mod.checkGatewayVisitState;
}

function openVisit(id: string): VisitView {
  return {
    ...FLOOR_VISIT,
    id,
    report: null,
    finishedAt: null,
  };
}

function answerVisitGet(
  path: string,
  visits: Map<string, VisitView>,
): (VisitView & { cost: unknown }) | undefined {
  const match = /^\/station-runs\/([^/]+)$/.exec(path);

  if (!match) {
    return undefined;
  }

  const visit = visits.get(match[1]);

  return visit ? { ...visit, cost: null } : undefined;
}
