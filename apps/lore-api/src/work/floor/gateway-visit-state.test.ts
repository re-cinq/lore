import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFloorClient,
  serviceToken,
  type VisitView,
} from "@re-cinq/floor-client";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FLOOR_VISIT } from "./floor-run.fixtures.js";
import { checkGatewayVisitState } from "./gateway-visit-state.js";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");

afterEach(() => {
  vi.useRealTimers();
});

describe("checkGatewayVisitState cache boundary", () => {
  it("asks the floor again at exactly 30 seconds, not before", async () => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    const open: VisitView = {
      ...FLOOR_VISIT,
      id: "v",
      report: null,
      finishedAt: null,
    };
    const recorded = recordedFloor(() => ({ ...open, cost: null }));

    await checkGatewayVisitState("v", recorded.floor);
    vi.setSystemTime(BASE_NOW_MS + 29_999);
    await checkGatewayVisitState("v", recorded.floor);
    const before = recorded.requests.length;

    vi.setSystemTime(BASE_NOW_MS + 30_000);
    await checkGatewayVisitState("v", recorded.floor);

    expect({ before, after: recorded.requests.length }).toEqual({
      before: 1,
      after: 2,
    });
  });
});

describe("checkGatewayVisitState refusals", () => {
  const open = (id: string): VisitView & { cost: null } => ({
    ...FLOOR_VISIT,
    id,
    report: null,
    finishedAt: null,
    cost: null,
  });

  it("refuses with visit_ended when the floor answers with a different visit than the one asked for", async () => {
    const recorded = recordedFloor(() => open("someone-elses-open-visit"));

    const result = await checkGatewayVisitState("my-visit", recorded.floor);

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended a visit id that climbs out of /station-runs onto another open visit", async () => {
    const floor = createFloorClient({
      url: "http://floor.test",
      token: serviceToken("test-token"),
      fetchFn: ((input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;

        return Promise.resolve(
          path === "/station-runs/visit-open"
            ? new Response(JSON.stringify(open("visit-open")))
            : new Response(JSON.stringify({ status: 404 }), { status: 404 }),
        );
      }) as typeof fetch,
    });

    const result = await checkGatewayVisitState(
      "elsewhere/../visit-open",
      floor,
    );

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended when the floor answers 200 with something that is not a visit", async () => {
    const recorded = recordedFloor(() => ({ items: [], nextCursor: null }));

    const result = await checkGatewayVisitState("v", recorded.floor);

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended a visit that has reported but whose finishedAt is not stamped yet", async () => {
    const recorded = recordedFloor(() => ({
      ...open("v"),
      report: { outcome: "success" },
    }));

    const result = await checkGatewayVisitState("v", recorded.floor);

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended when the floor answers the visit id without saying whether it finished", async () => {
    const recorded = recordedFloor(() => ({ id: "v", report: null }));

    const result = await checkGatewayVisitState("v", recorded.floor);

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended a token whose sub names no visit, even on a floor that answers any path with an open visit", async () => {
    const recorded = recordedFloor((request) =>
      open(decodeURIComponent(request.path.split("/").pop() ?? "")),
    );

    const result = await checkGatewayVisitState("", recorded.floor);

    expect(result).toEqual({ ok: false, reason: "visit_ended" });
  });

  it("refuses with visit_ended a sub of only spaces, even on a floor that answers any path with an open visit", async () => {
    const recorded = recordedFloor((request) =>
      open(decodeURIComponent(request.path.split("/").pop() ?? "")),
    );

    const result = await checkGatewayVisitState("   ", recorded.floor);

    expect({ result, asked: recorded.requests.length }).toEqual({
      result: { ok: false, reason: "visit_ended" },
      asked: 0,
    });
  });

  it("refuses with visit_ended a sub that is not a string instead of throwing", async () => {
    const recorded = recordedFloor(() => open("v"));

    const results = await Promise.all(
      [undefined, null, 42, { id: "v" }].map((sub) =>
        checkGatewayVisitState(sub, recorded.floor).catch((error: unknown) => ({
          threw: String(error),
        })),
      ),
    );

    expect(results).toEqual([
      { ok: false, reason: "visit_ended" },
      { ok: false, reason: "visit_ended" },
      { ok: false, reason: "visit_ended" },
      { ok: false, reason: "visit_ended" },
    ]);
  });

  it("refuses with visit_ended on one floor a visit another floor client answered open", async () => {
    const openFloor = recordedFloor(() => open("v"));
    const doneFloor = recordedFloor(() => ({
      ...open("v"),
      report: { outcome: "success" },
      finishedAt: "2026-11-26T00:05:00.000Z",
    }));

    const first = await checkGatewayVisitState("v", openFloor.floor);
    const second = await checkGatewayVisitState("v", doneFloor.floor);

    expect({ first, second }).toEqual({
      first: { ok: true },
      second: { ok: false, reason: "visit_ended" },
    });
  });

  it("refuses with visit_ended when no floor is given and the deployment has none configured", async () => {
    vi.stubEnv("FLOOR_API_URL", "");
    vi.stubEnv("FLOOR_SERVICE_TOKEN", "");

    try {
      const result = await checkGatewayVisitState("v");

      expect(result).toEqual({ ok: false, reason: "visit_ended" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
