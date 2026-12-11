// The probe marker over this deployment's database and Utopia (re-cinq/lore-security#2957), on only where `LORE_UTOPIA_LAG_PROBE` is `true` and Utopia can be read.

import type { Pool } from "pg";
import { errorMessage } from "@re-cinq/lore-shared";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import { recordLagProbe } from "@re-cinq/lore-shared/otel/trace-metrics.js";
import type { StatementItem } from "@re-cinq/lore-shared/utopia/statements.js";
import { utopiaGraphReadsFrom } from "@re-cinq/lore-shared/utopia/utopia-graph-reads.js";
import { kindSourceIdsFor } from "../../../outbound/utopia/kind-sources.js";
import {
  beginProbe,
  endProbe,
  pendingProbes,
  swapProbe,
} from "../../../outbound/utopia/lag-probes.js";
import { kindMirrorDeps } from "../kind-source.js";
import {
  startLagProbe,
  type LagProbeSeams,
  type ProbedPost,
} from "./lag-probe.js";

/** The probe's seams over this deployment's database and Utopia, or null where the probe is off. */
export function lagProbeSeams(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env,
): LagProbeSeams | null {
  const reads =
    env.LORE_UTOPIA_LAG_PROBE === "true" ? utopiaGraphReadsFrom(env) : null;

  return (
    reads && {
      store: probeStore(pool),
      knowledgeBaseOf: async (repo) =>
        (await kindSourceIdsFor(pool, repo, "test-coverage"))?.kbId ?? null,
      push: (repo, probeStatement) =>
        pushProbe(pool, env, { repo, probeStatement }),
      reads,
      now: () => Date.now(),
      record: recordLagProbe,
    }
  );
}

/** What the ingest route and the coverage mirror worker call once a post was mirrored: nothing, and no database asked for, where the probe is off; it never throws. */
export async function probeLagAfterPost(
  post: ProbedPost,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (env.LORE_UTOPIA_LAG_PROBE !== "true") {
    return;
  }

  try {
    const seams = lagProbeSeams(getPool(), env);

    await (seams && startLagProbe(seams, post));
  } catch (failure) {
    console.warn(
      `[utopia-lag-probe] ${post.repo}: not started: ${errorMessage(failure)}`,
    );
  }
}

/** Pushed with the push key of the repo's `test-coverage` source, as its own items are. */
async function pushProbe(
  pool: Pool,
  env: NodeJS.ProcessEnv,
  { repo, probeStatement }: { repo: string; probeStatement: StatementItem },
): Promise<void> {
  const deps = await kindMirrorDeps(pool, repo, "test-coverage", env);

  await deps?.push(probeStatement);
}

function probeStore(pool: Pool): LagProbeSeams["store"] {
  return {
    begin: (probe) => beginProbe(pool, probe),
    pending: () => pendingProbes(pool),
    swap: (from, to) => swapProbe(pool, from, to),
    end: (probe) => endProbe(pool, probe),
  };
}
