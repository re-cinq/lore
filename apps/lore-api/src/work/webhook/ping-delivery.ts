// Finds GitHub's record of delivering the ping a webhook was just sent, which says whether GitHub reached this host.
import type { PingDelivery } from "@re-cinq/lore-shared";

export interface HookDelivery {
  event: string;
  status_code: number;
  status: string;
  delivered_at: string;
}

export interface HookDeliveries {
  list(): Promise<HookDelivery[]>;
}

export interface PollTiming {
  looks: number;
  waitMs: number;
}

/** A minute: twelve looks five seconds apart, the window the onboarding check waits for GitHub. */
export const PING_WINDOW: PollTiming = { looks: 12, waitMs: 5_000 };

/** Looks again until the ping appears or the looks run out; GitHub lists a delivery only once it has been tried. */
export async function pingDeliveryOf(
  deliveries: HookDeliveries,
  since: Date,
  timing: PollTiming,
): Promise<PingDelivery | null> {
  const ping = (await deliveries.list()).find((delivery) =>
    isPingSince(delivery, since),
  );

  if (ping) {
    return { statusCode: ping.status_code, status: ping.status };
  }

  if (timing.looks <= 1) {
    return null;
  }
  await new Promise((resolve) => setTimeout(resolve, timing.waitMs));

  return pingDeliveryOf(deliveries, since, {
    ...timing,
    looks: timing.looks - 1,
  });
}

function isPingSince(delivery: HookDelivery, since: Date): boolean {
  return delivery.event === "ping" && new Date(delivery.delivered_at) >= since;
}
