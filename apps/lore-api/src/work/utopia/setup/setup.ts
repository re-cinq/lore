// Sets a repository up in Utopia, as a person or as the Utopia person Lore acts as: its restricted knowledge base in their workspace, and the Lore ontology and kind words in it. The sources the ingest pushes through are made by the mirrors, each the first time it pushes.

import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  LORE_KIND_WORDS,
  LORE_ONTOLOGY_VERSION,
  loreOntologyTurtle,
} from "@re-cinq/lore-shared/lore-ontology.js";
import type { UtopiaMirrorSettings } from "@re-cinq/lore-shared/models/repo-settings.js";
import type {
  KnowledgeBase,
  UtopiaSession,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool } from "pg";
import {
  saveUtopiaBase,
  saveUtopiaMirrorSettings,
  utopiaBaseFor,
} from "../../../outbound/utopia/sources.js";

export interface UtopiaSetupInput {
  repo: string;
  workspaceId: string;
  /** The knowledge base `lore.utopia_bases` already holds for the repo: setup keeps it, and never replaces it with another of the same name. */
  storedKbId?: string | null;
}

/** Setup as the route and a repo's first ingest run it: the stored base read first, the base set up, then stored. */
export async function setUpAndStoreRepo(
  pool: Pool,
  session: UtopiaSession,
  input: UtopiaSetupInput,
): Promise<UtopiaMirrorSettings> {
  const storedKbId = await utopiaBaseFor(pool, input.repo);
  const settings = await setUpRepoInUtopia(session, { ...input, storedKbId });

  await storeUtopiaSetup(pool, input.repo, settings);

  return settings;
}

export async function setUpRepoInUtopia(
  session: UtopiaSession,
  input: UtopiaSetupInput,
): Promise<UtopiaMirrorSettings> {
  const kbId = await knowledgeBaseFor(session, input);

  await installOntology(session, kbId);

  return { kb_id: kbId, ontology_version: LORE_ONTOLOGY_VERSION };
}

/** The base first, to lore.utopia_bases, which a base with no repo row is found by, then the repo's settings, which gate its mirror. */
export async function storeUtopiaSetup(
  pool: Pool,
  repo: string,
  settings: UtopiaMirrorSettings,
): Promise<void> {
  await saveUtopiaBase(pool, repo, settings.kb_id);
  await saveUtopiaMirrorSettings(pool, repo, settings);
}

/** Idempotent on Utopia's side: a re-import of the same turtle plans no change, and a kind word bound again stays bound. A base set up under an older ontology is upgraded the same way. */
export async function installOntology(
  session: UtopiaSession,
  kbId: string,
): Promise<void> {
  await session.importOntology(
    kbId,
    await loreOntologyTurtle(),
    "lore-ontology.ttl",
  );
  await Promise.all(
    LORE_KIND_WORDS.map(({ word, classKey }) =>
      session.bindKindWord(kbId, word, classKey),
    ),
  );
}

/** The name of the empty base Lore makes first in a workspace that has none, so the workspace's default base, which Utopia keeps open for good, is never a repo's. */
export const PLACEHOLDER_BASE = "Workspace default (kept empty by Lore)";

const refused = (code: string) => apiError(409, { code });

/** A workspace's default base is never a repo's, even one named after it: a repo's base is restricted, which the default base cannot be. No base that every member of the workspace reads is ever taken. */
async function knowledgeBaseFor(
  session: UtopiaSession,
  input: UtopiaSetupInput,
): Promise<string> {
  const listed = await session.listKnowledgeBases(input.workspaceId);

  return (
    storedBaseIn(listed, input) ??
    restrictedBaseNamed(listed, input.repo) ??
    (await createRestrictedBase(session, input, listed))
  );
}

/** The stored base, kept while it is listed and restricted; null when none is stored. Setup never replaces a stored base: moving a repo off one is a separate step. */
function storedBaseIn(
  listed: KnowledgeBase[],
  { repo, workspaceId, storedKbId }: UtopiaSetupInput,
): string | null {
  if (!storedKbId) {
    return null;
  }

  const stored = listed.find((kb) => kb.id === storedKbId);

  enforceTrue(
    stored,
    refused("utopia_base_not_listed"),
    `${repo}'s knowledge base ${storedKbId} is not listed for this Utopia account in workspace ${workspaceId}: it is in another workspace, or restricted without this account on its member list. Run setup as a member of that base, or add this account to its members in Utopia; setup does not replace it`,
  );

  return enforceRestricted(stored, repo);
}

function restrictedBaseNamed(
  listed: KnowledgeBase[],
  repo: string,
): string | null {
  const named = listed.filter((kb) => kb.name === repo && !kb.is_default);
  const restricted = named.find((kb) => kb.visibility === "restricted");

  if (restricted || named.length === 0) {
    return restricted?.id ?? null;
  }

  return enforceRestricted(named[0], repo);
}

async function createRestrictedBase(
  session: UtopiaSession,
  { repo, workspaceId }: UtopiaSetupInput,
  listed: KnowledgeBase[],
): Promise<string> {
  if (listed.length === 0) {
    await session.createKnowledgeBase(workspaceId, PLACEHOLDER_BASE, "open");
  }

  return enforceRestricted(
    await session.createKnowledgeBase(workspaceId, repo),
    repo,
  );
}

/** A listed base without a visibility counts as open. */
function enforceRestricted(kb: KnowledgeBase, repo: string): string {
  enforceTrue(
    kb.visibility === "restricted",
    refused("utopia_base_open"),
    `${repo}'s knowledge base ${kb.id} is open: every member of its Utopia workspace can read it, so Lore does not mirror to it. Restrict it in Utopia, then run setup again; a workspace's default base stays open, and moving a repo off it is a separate step`,
  );

  return kb.id;
}
