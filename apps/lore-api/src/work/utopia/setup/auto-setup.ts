// A repo's first mirrored ingest sets its Utopia knowledge base up when the deployment holds a Utopia write token: the setup a person runs through the setup route, run as the Utopia person Lore acts as, in the workspace the deployment names. A base set up under an older ontology is upgraded the same way.

import { LORE_ONTOLOGY_VERSION } from "@re-cinq/lore-shared/lore-ontology.js";
import type { UtopiaMirrorSettings } from "@re-cinq/lore-shared/models/repo-settings.js";
import {
  utopiaClientFrom,
  type UtopiaEnv,
  type UtopiaSession,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool } from "pg";
import {
  deleteKindSource,
  EXTRACTION_OFF_KINDS,
  kindSourceIdsFor,
  type MirrorKind,
} from "../../../outbound/utopia/kind-sources.js";
import {
  clearUtopiaCursors,
  saveUtopiaMirrorSettings,
} from "../../../outbound/utopia/sources.js";
import { installOntology, setUpAndStoreRepo } from "./setup.js";

const settingUp = new Map<string, Promise<string>>();
const upgrading = new Map<string, Promise<void>>();
const silencing = new Map<string, Promise<void>>();
const splitting = new Map<string, Promise<void>>();
const extracting = new Map<string, Promise<void>>();

/** Answers the id of the knowledge base set up. Two ingests of one repo in this process share one setup; across processes, finding the base by name keeps it at one base. */
export function autoSetUpRepo(
  pool: Pool,
  repo: string,
  env: UtopiaEnv,
): Promise<string> {
  return sharedPerRepo(settingUp, repo, () => setUpAndStore(pool, repo, env));
}

/** Re-imports the ontology into the repo's base and stores the version it now holds, and no other key of the block it read before the import, so a cursor or an edge state written meanwhile stays; two ingests of one repo in this process share one upgrade. */
export function autoUpgradeOntology(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  return sharedPerRepo(upgrading, repo, async () => {
    await installOntology(loreSession(env), mirror.kb_id);
    await saveUtopiaMirrorSettings(pool, repo, {
      kb_id: mirror.kb_id,
      ontology_version: LORE_ONTOLOGY_VERSION,
    });
  });
}

/** Patches the repo's stored `git-history` and `github` sources to `extract: false` and stores that it was done once there was a source to patch (one made after this is born off); two ingests of one repo in this process share one pass. */
export function autoSilenceExtraction(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  return sharedPerRepo(silencing, repo, async () => {
    const patched = await patchStoredSources(pool, repo, mirror.kb_id, env);

    if (patched > 0) {
      await saveUtopiaMirrorSettings(pool, repo, {
        kb_id: mirror.kb_id,
        sources_extract_off: true,
      });
    }
  });
}

/** Once per repo: the `git-history` source is shown as `commits`, and the `github` source, which held issues, pull requests, tags and releases together, is deleted with its documents, along with the walk cursors, so the next walks push each into the source of its kind; two ingests of one repo in this process share one pass. */
export function autoSplitHistorySources(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  return sharedPerRepo(splitting, repo, () =>
    splitHistorySources(pool, { repo, kbId: mirror.kb_id }, env),
  );
}

/** The kinds whose sources hold the repo's history. */
const HISTORY_KINDS: readonly MirrorKind[] = [
  "git-history",
  "issues",
  "pull-requests",
  "releases",
];

/** Once per repo that asks for it (`history_extract`): its history sources are patched to `extract: true` and their documents re-extracted, then `history_extract_applied` is stored; two ingests of one repo in this process share one pass. */
export function autoExtractHistory(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  return sharedPerRepo(extracting, repo, () =>
    extractHistory(pool, { repo, kbId: mirror.kb_id }, env),
  );
}

async function extractHistory(
  pool: Pool,
  { repo, kbId }: RepoBase,
  env: UtopiaEnv,
): Promise<void> {
  const stored = await Promise.all(
    HISTORY_KINDS.map((kind) => sourceInBase(pool, repo, kind, kbId)),
  );
  const present = stored.filter((source) => source !== null);

  await Promise.all(
    present.map((source) => extractSource(kbId, source.id, env)),
  );
  await saveUtopiaMirrorSettings(pool, repo, {
    kb_id: kbId,
    history_extract_applied: true,
  });
}

async function extractSource(
  kbId: string,
  sourceId: string,
  env: UtopiaEnv,
): Promise<void> {
  const session = loreSession(env);

  await session.patchSourceConfig(kbId, sourceId, { extract: true });
  await session.reExtractSource(kbId, sourceId);
}

interface RepoBase {
  repo: string;
  kbId: string;
}

async function splitHistorySources(
  pool: Pool,
  { repo, kbId }: RepoBase,
  env: UtopiaEnv,
): Promise<void> {
  const commits = await sourceInBase(pool, repo, "git-history", kbId);
  const github = await sourceInBase(pool, repo, "github", kbId);

  await Promise.all([
    commits && loreSession(env).renameSource(kbId, commits.id, "commits"),
    github && dropGithubSource(pool, { repo, kbId }, github.id, env),
  ]);

  if (commits || github) {
    await saveUtopiaMirrorSettings(pool, repo, {
      kb_id: kbId,
      history_sources_split: true,
    });
  }
}

async function dropGithubSource(
  pool: Pool,
  { repo, kbId }: RepoBase,
  sourceId: string,
  env: UtopiaEnv,
): Promise<void> {
  await loreSession(env).deleteSource(kbId, sourceId);
  await deleteKindSource(pool, repo, "github");
  await clearUtopiaCursors(pool, repo);
}

async function sourceInBase(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
  kbId: string,
) {
  const stored = await kindSourceIdsFor(pool, repo, kind);

  return stored?.kbId === kbId ? stored : null;
}

async function patchStoredSources(
  pool: Pool,
  repo: string,
  kbId: string,
  env: UtopiaEnv,
): Promise<number> {
  const session = loreSession(env);
  const stored = await Promise.all(
    EXTRACTION_OFF_KINDS.map((kind) => kindSourceIdsFor(pool, repo, kind)),
  );
  const inBase = stored.filter((source) => source?.kbId === kbId);

  await Promise.all(
    inBase.map((source) =>
      session.patchSourceConfig(kbId, source!.id, { extract: false }),
    ),
  );

  return inBase.length;
}

/** One call per key runs at a time in this process; a second call while it runs shares its answer. */
export function sharedPerRepo<T>(
  running: Map<string, Promise<T>>,
  repo: string,
  start: () => Promise<T>,
): Promise<T> {
  const key = repo.toLowerCase();
  const shared = running.get(key) ?? start().finally(() => running.delete(key));

  running.set(key, shared);

  return shared;
}

async function setUpAndStore(
  pool: Pool,
  repo: string,
  env: UtopiaEnv,
): Promise<string> {
  const settings = await setUpAndStoreRepo(pool, loreSession(env), {
    repo,
    workspaceId: env.UTOPIA_WORKSPACE_ID!,
  });

  return settings.kb_id;
}

export function loreSession(env: UtopiaEnv): UtopiaSession {
  return utopiaClientFrom(env).withCredential(env.UTOPIA_TOKEN!);
}
