// The Utopia source a kind of mirrored thing is pushed to (specs/utopia-graph-mirror FR18): in the repo's knowledge base, the `docs`, `git-history`, `issues`, `pull-requests` or `releases` api source that takes whole text documents, or the `test-coverage` statements source, created the first time one is pushed to.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { UtopiaMirrorSettingsSchema } from "@re-cinq/lore-shared/models/repo-settings.js";
import {
  utopiaAutoSetupConfigured,
  utopiaClientFrom,
  type UtopiaEnv,
  type UtopiaSource,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type {
  DocumentMirrorDeps,
  MirrorDeps,
} from "@re-cinq/lore-shared/utopia/push-items.js";
import type { EdgeWriterDeps } from "@re-cinq/lore-shared/utopia/write-edge-sets.js";
import {
  parseEdgePhases,
  type EdgePhases,
} from "@re-cinq/lore-shared/utopia/edge-phases.js";
import type { Pool } from "pg";
import {
  EXTRACTION_OFF_KINDS,
  kindSourceFor,
  kindSourceIdsFor,
  saveKindSource,
  type KindSourceKey,
  type MirrorKind,
} from "../../outbound/utopia/kind-sources.js";
import { projectFor } from "../../outbound/project-boot.js";
import { saveUtopiaDocsSourceId } from "../../outbound/utopia/sources.js";
import { loreSession, sharedPerRepo } from "./setup/auto-setup.js";
import { repoKnowledgeBase } from "./repo-mirror.js";

const creating = new Map<string, Promise<UtopiaSource>>();

/** The stored source while it belongs to the repo's knowledge base; else a new one, which needs the deployment's write token. Two pushes of one repo and kind in this process share one creation. */
export async function kindSourceOf(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): Promise<UtopiaSource> {
  const kbId = await repoKnowledgeBase(pool, repo, env);

  enforceTrue(
    kbId,
    Error,
    `${repo} has no Utopia knowledge base and this deployment cannot set one up`,
  );

  return kindSourceIn(pool, { repo, kind, kbId: kbId! }, env);
}

/** Pushes the statements of a kind to its source in the repo's knowledge base, or null when the repo has no knowledge base and the deployment cannot set one up, so there is nothing to mirror to. */
export async function kindMirrorDeps(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): Promise<MirrorDeps | null> {
  const source = await kindSourceIfBase(pool, repo, kind, env);

  return (
    source && {
      push: (pushed, beforeAttempt) =>
        utopiaClientFrom(env).pushStatements(source, pushed, beforeAttempt),
    }
  );
}

type CoverageEnv = UtopiaEnv & { LORE_UTOPIA_EDGE_RELATIONS?: string };

/** Where each relation stands on its way from statement items to edges, from `LORE_UTOPIA_EDGE_RELATIONS` (`covers:edges,validated_by:drain`). Empty by default: every relation stays a statement. An edge phase needs a Utopia with the edge-set route (re-cinq/utopia RC-055); the order of the phases is docs/building-lore/utopia-edge-switchover.md. */
export function edgePhasesOf(env: CoverageEnv = process.env): EdgePhases {
  return parseEdgePhases(env.LORE_UTOPIA_EDGE_RELATIONS);
}

/** {@link kindMirrorDeps} for the `test-coverage` source, with the edge writer once a relation is moved. */
export async function coverageMirrorDeps(
  pool: Pool,
  repo: string,
  env: CoverageEnv = process.env,
): Promise<(MirrorDeps & { edges?: EdgeWriterDeps }) | null> {
  const source = await kindSourceIfBase(pool, repo, "test-coverage", env);

  return source && coverageDepsOf(source, env);
}

function coverageDepsOf(
  source: UtopiaSource,
  env: CoverageEnv,
): MirrorDeps & { edges?: EdgeWriterDeps } {
  const client = utopiaClientFrom(env);
  const push: MirrorDeps["push"] = (pushed, beforeAttempt) =>
    client.pushStatements(source, pushed, beforeAttempt);
  const phases = edgePhasesOf(env);
  const edges: EdgeWriterDeps = {
    phases,
    putEdgeSet: (request, before) => client.putEdgeSet(source, request, before),
    deleteEdgeSet: (set, before) => client.deleteEdgeSet(source, set, before),
  };

  return phases.size > 0 ? { push, edges } : { push };
}

/** {@link kindMirrorDeps} for a kind whose source takes whole text documents. */
export async function kindDocumentDeps(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): Promise<DocumentMirrorDeps | null> {
  const source = await kindSourceIfBase(pool, repo, kind, env);

  return (
    source && {
      push: (document) => utopiaClientFrom(env).pushDocument(source, document),
    }
  );
}

/** {@link kindDocumentDeps}, had on the first push, so a walk that finds nothing to push makes no source. */
export function lazyKindDocumentDeps(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): DocumentMirrorDeps {
  let held: Promise<DocumentMirrorDeps | null> | undefined;

  return {
    push: async (document) => {
      held ??= kindDocumentDeps(pool, repo, kind, env);
      const deps = await held;

      enforceTrue(
        deps,
        Error,
        `${repo} has no Utopia knowledge base to mirror its ${kind} to`,
      );

      return deps!.push(document);
    },
  };
}

/** Deletes what the kind's source holds marked missing, with the deployment's write token; a repo that never had the source has nothing to sweep. */
export async function sweepKindSource(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): Promise<void> {
  const stored = await kindSourceIdsFor(pool, repo, kind);

  if (!stored) {
    return;
  }
  enforceTrue(
    env.UTOPIA_TOKEN,
    Error,
    `sweeping the ${kind} source of ${repo} needs UTOPIA_TOKEN`,
  );
  await loreSession(env).cleanupMissing(stored.kbId, stored.id);
}

/** {@link kindMirrorDeps}, had on the first push, so a walk that finds nothing to push makes no source. */
export function lazyKindMirrorDeps(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv = process.env,
): MirrorDeps {
  let held: Promise<MirrorDeps | null> | undefined;

  return {
    push: async (pushed) => {
      held ??= kindMirrorDeps(pool, repo, kind, env);
      const deps = await held;

      enforceTrue(
        deps,
        Error,
        `${repo} has no Utopia knowledge base to mirror its ${kind} to`,
      );

      return deps!.push(pushed);
    },
  };
}

async function kindSourceIfBase(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  env: UtopiaEnv,
): Promise<UtopiaSource | null> {
  const kbId = await repoKnowledgeBase(pool, repo, env);

  return kbId ? kindSourceIn(pool, { repo, kind, kbId }, env) : null;
}

async function kindSourceIn(
  pool: Pool,
  wanted: KindSourceKey,
  env: UtopiaEnv,
): Promise<UtopiaSource> {
  const { repo, kind } = wanted;
  const stored = await kindSourceFor(pool, wanted);

  if (stored) {
    return stored;
  }

  return sharedPerRepo(creating, `${repo}:${kind}`, () =>
    createKindSource(pool, wanted, env),
  );
}

async function createKindSource(
  pool: Pool,
  wanted: KindSourceKey,
  env: UtopiaEnv,
): Promise<UtopiaSource> {
  const { repo, kind } = wanted;

  enforceTrue(
    utopiaAutoSetupConfigured(env),
    Error,
    `${repo} has no Utopia ${kind} source and this deployment cannot create one`,
  );
  const source = await newSourceFor(env, wanted);

  await saveKindSource(pool, wanted, source);

  if (kind === "docs") {
    await saveUtopiaDocsSourceId(pool, repo, source.id);
  }

  return source;
}

async function newSourceFor(
  env: UtopiaEnv,
  { repo, kind, kbId }: KindSourceKey,
): Promise<UtopiaSource> {
  const extractHistory = await historyExtractOn(repo);

  return newSource(loreSession(env), kbId, { kind, extractHistory });
}

/** True when the repo's settings ask for its history to be read by Utopia's AI (ADR-052). */
async function historyExtractOn(repo: string): Promise<boolean> {
  const settings = await (await projectFor(repo)).settings.rawSettings();
  const mirror = UtopiaMirrorSettingsSchema.safeParse(settings?.utopia);

  return mirror.success && mirror.data.history_extract === true;
}

/** A source is named for what the Library shows in it: the commits kind keeps its `git-history` key and shows as `commits`. */
const SOURCE_NAMES: Partial<Record<MirrorKind, string>> = {
  "git-history": "commits",
};

/** The statements kind takes structured items, each name an identity Lore already knows to be unique (a path, a test title, a statement id), the others whole text documents. */
function newSource(
  session: ReturnType<typeof loreSession>,
  kbId: string,
  { kind, extractHistory }: { kind: MirrorKind; extractHistory: boolean },
): Promise<UtopiaSource> {
  return kind === "test-coverage"
    ? session.createStatementsSource(kbId, kind, { names: "identity" })
    : session.createApiSource(
        kbId,
        SOURCE_NAMES[kind] ?? kind,
        EXTRACTION_OFF_KINDS.includes(kind) && !extractHistory
          ? { extract: false }
          : {},
      );
}
