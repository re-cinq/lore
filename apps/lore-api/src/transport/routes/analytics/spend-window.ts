import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { spendInterval } from "../../../work/analytics/compute-cost.js";
import { SpendWindowSchema } from "./spend-window-schema.js";
import type { SpendWindow } from "./spend-window-db.js";
import { readLlmSpend } from "./spend-window-llm.js";
import { readAnthropicSpend } from "./spend-window-anthropic.js";
import { readCloudSpend } from "./spend-window-gcp.js";
import { readUnitCosts } from "./spend-window-units.js";
import {
  readComputeSpend,
  type SpendWindowDeps,
} from "./spend-window-compute.js";
import { withPool } from "../with-pool.js";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";

export type { SpendWindowDeps } from "./spend-window-compute.js";

// The whole spend screen in one interval-scoped call (absorbed the old month-to-date /api/spend): metered llm_calls, billed anthropic_cost_daily, and a central-cluster-only compute estimate.

const defaultDeps = (): SpendWindowDeps => ({
  env: process.env,
  now: () => new Date(),
  floor: floorIfConfigured(),
});

const SPEND_WINDOW_OPTIONS = zodResponse(
  { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
  SpendWindowSchema,
  {
    name: "SpendWindow",
    description:
      "The spend screen in one interval-scoped call: metered and billed LLM spend, their breakdowns, and the estimated Kubernetes compute cost",
    errors: [400],
  },
);

export function spendWindowRoute(
  getPool: () => Pool | null,
  deps: SpendWindowDeps = defaultDeps(),
): ServerRoute {
  return {
    method: "GET",
    path: "/api/analytics/spend-window",
    options: SPEND_WINDOW_OPTIONS,
    handler: withPool(getPool, (pool, request, h) =>
      serveSpendWindow(pool, deps, request, h),
    ),
  };
}

/** Spend over one window, from the billing export where there is one and the per-call estimate otherwise — the estimate is labelled, so a reader knows which they are looking at. */
async function serveSpendWindow(
  pool: Pool,
  deps: SpendWindowDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const win = resolveWindow(
    request.query as Record<string, string | undefined>,
    deps,
  );

  return h
    .response(await spendWindowBody(pool, win, deps, readableReposOf(request)))
    .code(200);
}

/** The window to report on, as INCLUSIVE day bounds — `[from 00:00, to + 1 day)`. A bad range is the caller's error (400), not a server failure, which is why the parse is caught here rather than left to the error shaper. */
function resolveWindow(
  q: Record<string, string | undefined>,
  deps: SpendWindowDeps,
): SpendWindow {
  let interval: { from: string; to: string };

  try {
    interval = spendInterval(q.from, q.to, deps.now());
  } catch (err) {
    throw apiError(400)((err as Error).message);
  }

  return {
    interval,
    fromTs: `${interval.from}T00:00:00Z`,
    toTs: new Date(
      Date.parse(`${interval.to}T00:00:00Z`) + 24 * 60 * 60 * 1000,
    ).toISOString(),
  };
}

async function spendWindowBody(
  pool: Pool,
  win: SpendWindow,
  deps: SpendWindowDeps,
  readable: string[] | null,
) {
  return {
    interval: win.interval,
    llm: await readLlmSpend(pool, win, deps.floor, readable),
    billed: await readAnthropicSpend(pool, win),
    gcp: await readCloudSpend(pool, win, "gcp"),
    compute: await readComputeSpend(pool, win, deps),
    unit_costs: await readUnitCosts(pool, win, readable),
    azure: await readCloudSpend(pool, win, "azure"),
  };
}
