import { describe, it, expect } from "vitest";
import { pingDeliveryOf, type HookDeliveries } from "./ping-delivery.js";

const SINCE = new Date("2026-11-28T10:00:00Z");

function answering(
  pages: {
    event: string;
    status_code: number;
    status: string;
    delivered_at: string;
  }[][],
): HookDeliveries & { asked: number } {
  const queue = [...pages];
  const deliveries = {
    asked: 0,
    list: () => {
      deliveries.asked += 1;

      return Promise.resolve(queue.shift() ?? []);
    },
  };

  return deliveries;
}

describe("pingDeliveryOf", () => {
  it("answers the ping delivered at 10:00:03 with HTTP 502, found on the second look", async () => {
    const deliveries = answering([
      [
        {
          event: "push",
          status_code: 200,
          status: "OK",
          delivered_at: "2026-11-28T10:00:02Z",
        },
      ],
      [
        {
          event: "ping",
          status_code: 502,
          status: "Bad Gateway",
          delivered_at: "2026-11-28T10:00:03Z",
        },
      ],
    ]);

    expect(
      await pingDeliveryOf(deliveries, SINCE, { looks: 3, waitMs: 0 }),
    ).toEqual({ statusCode: 502, status: "Bad Gateway" });
  });

  it("answers null after 3 looks when only a ping from 09:00, before the check began, is listed", async () => {
    const old = [
      {
        event: "ping",
        status_code: 200,
        status: "OK",
        delivered_at: "2026-11-28T09:00:00Z",
      },
    ];
    const deliveries = answering([old, old, old, old]);

    expect({
      found: await pingDeliveryOf(deliveries, SINCE, { looks: 3, waitMs: 0 }),
      asked: deliveries.asked,
    }).toEqual({ found: null, asked: 3 });
  });
});
