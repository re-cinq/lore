import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  EDGE_STATES,
  parseEdgeStates,
  type EdgeStates,
} from "@re-cinq/lore-shared/utopia/edge-phases.js";
import type { Pool, PoolClient } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { zodResponse } from "../../../http/zod-response.js";
import { zodValidate } from "../../../http/zod-validate.js";
import { bearerScope } from "../../../http/bearer-scope.js";
import { repoLevel } from "../../../http/repo-guard.js";
import { withPool } from "../../with-pool.js";
import { advanceSwitchOver } from "../../../../work/utopia/edges/switch-over.js";
import { switchOverDepsFor } from "../../../../work/utopia/edges/switch-over-deps.js";
import type { SwitchOverDeps } from "../../../../work/utopia/edges/switch-port.js";
import { edgeTargetOf } from "../../../../work/utopia/kind-source.js";
import { GROUPS } from "../../../../work/utopia/edges/switch-moves.js";
import { enforceRepoHeld, enforceUtopiaConfigured } from "./setup.js";

const StatesSchema = z.record(z.string(), z.enum(EDGE_STATES));

const EdgeSwitchBody = z
  .object({
    /** The state each relation is to reach; a relation not named goes to `statements`. Absent, the deployment's target (`LORE_UTOPIA_EDGE_RELATIONS`). */
    target: StatesSchema.optional(),
  })
  .nullable()
  .optional();

type EdgeSwitchBody = z.infer<typeof EdgeSwitchBody>;

const EdgeSwitchReportSchema = z.object({
  states: StatesSchema,
  target: StatesSchema,
  done: z.boolean(),
  waiting: z.string().nullable(),
  steps: z.array(z.string()),
});

const OPTIONS = {
  ...bearerScope("admin"),
  ...repoLevel("admin"),
  validate: { payload: zodValidate(EdgeSwitchBody) },
};

/** POST /api/repos/{owner}/{repo}/utopia/edge-switch — moves the repository's relations between statement items and edges towards a target, as far as it can now, and says what it waits for; the next call goes on from there (specs/utopia-graph-mirror FR22.16). */
export function utopiaEdgeSwitchRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/utopia/edge-switch",
    options: zodResponse(OPTIONS, EdgeSwitchReportSchema, {
      name: "UtopiaEdgeSwitchReport",
      description:
        "Where each relation stands now, the target, the changes this call made in order, and what the switch-over waits for when it is not done",
      errors: [400, 404, 409],
    }),
    handler: withPool(getPool, serveEdgeSwitch),
  };
}

async function serveEdgeSwitch(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const target = targetOf(request.payload as EdgeSwitchBody);

  enforceUtopiaConfigured();
  await enforceRepoHeld(pool, repo);

  return h.response(
    await oneSwitchAtATime(pool, repo, async (lock) =>
      advanceSwitchOver(await heldDeps(pool, repo, lock), target),
    ),
  );
}

/** The switch-over's connection and its check: every state change and every progress is written on the connection that holds the lock, after the check that it reported no error, so a switch-over that lost its lock writes neither over the one that took it, and sends Utopia no further change. */
interface HeldLock {
  stillHeld(): void;
  connection: Pool;
}

async function heldDeps(
  pool: Pool,
  repo: string,
  { stillHeld, connection }: HeldLock,
): Promise<SwitchOverDeps> {
  const deps = await switchOverDepsFor(pool, repo, { changeOn: connection });

  enforceTrue(
    deps,
    apiError(409, { code: "utopia_not_set_up" }),
    `${repo} has no Utopia knowledge base its test-coverage source belongs to, or shares it with another repository, or this deployment holds no Utopia token to move its relations with`,
  );

  return {
    ...deps!,
    change: (change) => held(stillHeld, () => deps!.change(change)),
    saveProgress: (progress) =>
      held(stillHeld, () => deps!.saveProgress(progress)),
    markQuiet: () => held(stillHeld, () => deps!.markQuiet()),
    ...outwardWrites(deps!, stillHeld),
  };
}

/** What the switch-over changes outside Postgres goes out only while the lock holds too: a call that lost it must not unbind a phrase the call that took it has bound again. */
function outwardWrites(
  deps: SwitchOverDeps,
  stillHeld: () => void,
): Pick<SwitchOverDeps, "pushDocs" | "cleanUpSets" | "base"> {
  const { base } = deps;

  return {
    pushDocs: () => held(stillHeld, () => deps.pushDocs()),
    cleanUpSets: () => held(stillHeld, () => deps.cleanUpSets()),
    base: {
      ...base,
      unbind: (phrase) => held(stillHeld, () => base.unbind(phrase)),
      bind: (relation, phrase) =>
        held(stillHeld, () => base.bind(relation, phrase)),
    },
  };
}

function held<Result>(
  stillHeld: () => void,
  write: () => Promise<Result>,
): Promise<Result> {
  stillHeld();

  return write();
}

/** The target asked for, or the deployment's; one that the states' own rules refuse is a 400 that names the problem. */
function targetOf(body: EdgeSwitchBody): EdgeStates {
  const target = body?.target ?? deploymentTarget();
  const parsed = parseEdgeStates(target);

  enforceTrue(
    !("problem" in parsed),
    apiError(400, { code: "impossible_target" }),
    "problem" in parsed ? parsed.problem : "",
  );

  return target as EdgeStates;
}

/** `LORE_UTOPIA_EDGE_RELATIONS` names a phase per relation: `drain` is the state `draining`, `edges` the state `edges`. */
function deploymentTarget(): EdgeStates {
  const phases = edgeTargetOf();

  return Object.fromEntries(
    GROUPS.flatMap(({ relations }) => relations).flatMap((relation) => {
      const phase = phases.get(relation);

      return phase
        ? [[relation, phase === "drain" ? "draining" : "edges"]]
        : [];
    }),
  );
}

/** The connection that held the lock is closed, so the lock goes with it whatever the run threw. */
const NOT_POOLED_AGAIN = true;

const LOCK_SQL = "(hashtext(lower($1)), hashtext('/edge-switch'))";

/** The repositories this process is switching over, per pool. */
const switching = new WeakMap<Pool, Set<string>>();

type Run<Result> = (lock: HeldLock) => Promise<Result>;

/** One switch-over of a repository at a time, whichever pod is asked, and one switch-over at a time in each lore-api: each holds a connection of the pool for its lock while its work asks the pool for more, so several at once could take every connection and wait for each other. A second call is a 409 and changes nothing. */
async function oneSwitchAtATime<Result>(
  pool: Pool,
  repo: string,
  run: Run<Result>,
): Promise<Result> {
  const busy = switching.get(pool) ?? new Set<string>();

  switching.set(pool, busy);
  enforceTrue(
    busy.size === 0,
    apiError(409, { code: "switch_running" }),
    `this lore-api is switching ${[...busy].join(", ")} over; ask again when that call has answered`,
  );
  busy.add(repo);

  try {
    return await onLockConnection(pool, repo, run);
  } finally {
    busy.delete(repo);
  }
}

async function onLockConnection<Result>(
  pool: Pool,
  repo: string,
  run: Run<Result>,
): Promise<Result> {
  const client = await pool.connect();
  const lost: Error[] = [];
  const onError = (error: Error) => lost.push(error);

  client.on("error", onError);

  try {
    return await whileLocked(client, repo, () =>
      run({ stillHeld: heldUnless(lost), connection: onlyThis(client) }),
    );
  } finally {
    client.removeListener("error", onError);
    client.release(NOT_POOLED_AGAIN);
  }
}

/** A pool that hands out the one connection and keeps it: the caller of the switch-over closes it. */
function onlyThis(client: PoolClient): Pool {
  const query = client.query.bind(client);
  const kept = { query, release: () => undefined };

  return { query, connect: () => Promise.resolve(kept) } as unknown as Pool;
}

/** Throws once the lock's connection reported an error: the lock went with it, and another call may hold it now. */
function heldUnless(lost: readonly Error[]): () => void {
  return () =>
    enforceTrue(
      lost.length === 0,
      apiError(503, { code: "switch_lock_lost" }),
      `the switch-over lost its lock (${lost.at(0)?.message}); no further state is changed, ask again`,
    );
}

async function whileLocked<Result>(
  client: PoolClient,
  repo: string,
  run: () => Promise<Result>,
): Promise<Result> {
  const { rows } = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock${LOCK_SQL} AS locked`,
    [repo],
  );

  enforceTrue(
    rows.at(0)?.locked === true,
    apiError(409, { code: "switch_running" }),
    `another call is switching ${repo} over; ask again when it has answered`,
  );

  return run();
}
