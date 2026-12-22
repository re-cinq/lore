import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { text as readRequestText } from "node:stream/consumers";
import { defineStation, type RunningStation } from "@re-cinq/floor-station";
import { describe, expect, it } from "vitest";
import type { LoreClient } from "../index.js";
import { createTestLore } from "../testing.js";

const NOTIFIED_AT = "2026-12-21T12:00:00.000Z";

interface ChatMessage {
  text: string;
  aborted: boolean;
}

interface PostedStationReport {
  visitId: string;
  worker: string;
  report: {
    outcome: string;
    produced?: Record<string, string>;
    error?: string;
  };
}

interface RunningTestFloor {
  url: string;
  claimedTags: string[][];
  reports: PostedStationReport[];
  acked: string[];
  close: () => Promise<void>;
}

describe("external custom stations service on @re-cinq/floor-station", () => {
  it("claims a service station visit on @re-cinq/floor-station, reads the ticket through LoreClient and reports the produced value to the floor", async () => {
    const floor = await startTestFloor("412");
    const notified: ChatMessage[] = [];
    const lore = createTestLore({
      repos: {
        "acme/payments": {
          issues: [{ number: 412, title: "Retry webhooks" }],
        },
      },
    });
    const station = notifyOwnerStation(floor.url, lore, (message) => {
      notified.push(message);
    });

    try {
      const worked = await station.once();

      expect({
        worked,
        claimedTags: floor.claimedTags,
        notified,
        reports: floor.reports,
        acked: floor.acked,
      }).toEqual({
        worked: 1,
        claimedTags: [["station:notify-owner"]],
        notified: [{ text: "#412 Retry webhooks", aborted: false }],
        reports: [
          {
            visitId: "visit-1",
            worker: "station:notify-owner",
            report: {
              outcome: "success",
              produced: { notified_at: NOTIFIED_AT },
            },
          },
        ],
        acked: ["evt-1"],
      });
    } finally {
      await station.stop();
      await floor.close();
    }
  });

  it("reports outcome failed without sending a notification when the external stations service cannot read the ticket", async () => {
    const floor = await startTestFloor("999");
    const notified: ChatMessage[] = [];
    const lore = createTestLore({
      repos: {
        "acme/payments": {
          issues: [{ number: 412, title: "Retry webhooks" }],
        },
      },
    });
    const station = notifyOwnerStation(floor.url, lore, (message) => {
      notified.push(message);
    });

    try {
      const worked = await station.once();

      expect({
        worked,
        notified,
        reports: floor.reports,
        acked: floor.acked,
      }).toEqual({
        worked: 1,
        notified: [],
        reports: [
          {
            visitId: "visit-1",
            worker: "station:notify-owner",
            report: {
              outcome: "failed",
              error: expect.stringContaining("issue #999 not found"),
            },
          },
        ],
        acked: ["evt-1"],
      });
    } finally {
      await station.stop();
      await floor.close();
    }
  });
});

function notifyOwnerStation(
  floorUrl: string,
  lore: LoreClient,
  sendChat: (message: ChatMessage) => void,
): RunningStation {
  return defineStation(
    "notify-owner",
    async ({ needs }, tools) => {
      try {
        const ticket = await lore
          .project(needs.repo)
          .issues.get(Number(needs.issue_number));

        sendChat({
          text: `#${ticket.number} ${ticket.title}`,
          aborted: tools.signal.aborted,
        });
      } catch (cause) {
        return { outcome: "failed", error: String(cause) };
      }

      return {
        outcome: "success",
        produced: { notified_at: NOTIFIED_AT },
      };
    },
    { start: false, floorUrl, token: "floor_service_token" },
  );
}

async function startTestFloor(issueNumber: string): Promise<RunningTestFloor> {
  const claimedTags: string[][] = [];
  const reports: PostedStationReport[] = [];
  const acked: string[] = [];
  const routes = floorRoutes(issueNumber, { claimedTags, reports, acked });
  const server = createServer((request, response) => {
    answerFloor(routes, request, response).catch(() => response.destroy());
  });

  await listenLocal(server);

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    claimedTags,
    reports,
    acked,
    close: () => closeServer(server),
  };
}

type RouteHandler = (body: unknown) => { status: number; body: unknown };

function floorRoutes(
  issueNumber: string,
  state: {
    claimedTags: string[][];
    reports: PostedStationReport[];
    acked: string[];
  },
): Record<string, RouteHandler> {
  let dispatched = false;

  return {
    "POST /events/claim": (body) => {
      const claim = body as { tags: string[] };

      state.claimedTags.push(claim.tags);

      if (dispatched) {
        return { status: 200, body: [] };
      }
      dispatched = true;

      return {
        status: 200,
        body: [
          {
            id: "evt-1",
            name: "station_run.dispatch",
            payload: { visitId: "visit-1" },
          },
        ],
      };
    },
    "GET /station-runs/visit-1/brief": () => ({
      status: 200,
      body: {
        visitId: "visit-1",
        runId: "run-1",
        lineId: "notify-line",
        nodeId: "notify",
        iteration: 1,
        deadlineMinutes: 5,
        token: "visit_token_1",
        needs: [
          { name: "repo", kind: "value", value: "acme/payments" },
          { name: "issue_number", kind: "value", value: issueNumber },
        ],
      },
    }),
    "POST /events": (body) => {
      const posted = body as { payload: PostedStationReport };

      state.reports.push(posted.payload);

      return { status: 204, body: null };
    },
    "POST /events/evt-1/ack": () => {
      state.acked.push("evt-1");

      return { status: 204, body: null };
    },
  };
}

async function answerFloor(
  routes: Record<string, RouteHandler>,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isAuthorizedFloorToken(request.headers.authorization)) {
    sendReply(response, { status: 401, body: { detail: "unauthorized" } });

    return;
  }
  const route = routes[`${request.method ?? "GET"} ${request.url ?? "/"}`];
  const reply = await floorReply(route, request);

  sendReply(response, reply);
}

const VALID_FLOOR_TOKENS = new Set([
  "Bearer floor_service_token",
  "Bearer visit_token_1",
]);

function isAuthorizedFloorToken(authorization: string | undefined): boolean {
  return authorization !== undefined && VALID_FLOOR_TOKENS.has(authorization);
}

async function floorReply(
  route: RouteHandler | undefined,
  request: IncomingMessage,
): Promise<{ status: number; body: unknown }> {
  const raw = await readRequestText(request);

  if (!route) {
    return { status: 404, body: { detail: "not found" } };
  }

  return route(raw === "" ? undefined : (JSON.parse(raw) as unknown));
}

function sendReply(
  response: ServerResponse,
  reply: { status: number; body: unknown },
): void {
  response.writeHead(reply.status, { "content-type": "application/json" });
  response.end(reply.body === null ? "" : JSON.stringify(reply.body));
}

function listenLocal(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
