// Who can read each knowledge base Lore set up in Utopia, as Lore's own token sees it, logged when lore-api starts and answered after the bases are restricted.

import {
  utopiaAutoSetupConfigured,
  type KnowledgeBase,
  type UtopiaEnv,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool } from "pg";
import {
  listUtopiaBases,
  type StoredBase,
} from "../../../outbound/utopia/sources.js";
import { loreSession } from "./auto-setup.js";
import { describeFailure } from "./restrict-bases.js";

/** `default`: the workspace's default base, which Utopia keeps open for good. `unreachable`: not listed for Lore's token in `UTOPIA_WORKSPACE_ID`, so it is in another workspace or restricted without the Lore person on its member list. */
export type BaseState = "restricted" | "open" | "default" | "unreachable";

export interface BaseVisibility extends StoredBase {
  state: BaseState;
}

export function visibilityOf(
  stored: StoredBase[],
  listed: KnowledgeBase[],
): BaseVisibility[] {
  const byId = new Map(listed.map((kb) => [kb.id, kb]));

  return stored.map((base) => ({
    ...base,
    state: stateOf(byId.get(base.kb_id)),
  }));
}

function stateOf(kb: KnowledgeBase | undefined): BaseState {
  if (!kb) {
    return "unreachable";
  }

  if (kb.is_default) {
    return "default";
  }

  return kb.visibility === "restricted" ? "restricted" : "open";
}

/** Every base in `lore.utopia_bases`, read through Lore's token in the deployment's workspace. */
export async function loreBaseVisibility(
  pool: Pool,
  env: UtopiaEnv,
): Promise<BaseVisibility[]> {
  const stored = await listUtopiaBases(pool);
  const listed = await loreSession(env).listKnowledgeBases(
    env.UTOPIA_WORKSPACE_ID!,
  );

  return visibilityOf(stored, listed);
}

const WARNINGS: Record<Exclude<BaseState, "restricted">, string> = {
  open: "is open: every member of its Utopia workspace can read it. Restrict it with POST /api/utopia/bases/restrict.",
  default:
    "is its workspace's default base, which Utopia keeps open: every member of the workspace can read it. Move the repo to a base of its own.",
  unreachable:
    "is not listed for Lore's Utopia token in UTOPIA_WORKSPACE_ID: it is in another workspace, or restricted without the Lore person as a member, and Lore cannot read it.",
};

/** One line for each of Lore's bases that is not restricted; nothing on a deployment that cannot set bases up itself, and a failed check is one line, never a failed boot. */
export async function warnAboutUnrestrictedBases(
  pool: Pool,
  env: UtopiaEnv,
  log: (line: string) => void = console.error,
): Promise<void> {
  if (!utopiaAutoSetupConfigured(env)) {
    return;
  }

  try {
    const bases = await loreBaseVisibility(pool, env);

    bases
      .filter((base) => base.state !== "restricted")
      .forEach((base) => log(warningFor(base)));
  } catch (error) {
    log(
      `[utopia] cannot check who reads Lore's knowledge bases: ${String(error)}`,
    );
  }
}

function warningFor(base: BaseVisibility): string {
  const state = base.state as Exclude<BaseState, "restricted">;

  return `[utopia] ${base.name} (${base.kb_id}) ${WARNINGS[state]}`;
}

export interface VerifiedVisibility {
  visibility: BaseVisibility[];
  /** Set when Lore's token could not list the bases: `visibility` is then empty, and says nothing. */
  visibility_error?: string;
}

/** Each base as Lore's token lists it after a change; a failed listing is reported beside the change, never in place of it, with Utopia's status and code alone. */
export async function verifiedVisibility(
  pool: Pool,
  env: UtopiaEnv,
): Promise<VerifiedVisibility> {
  try {
    return { visibility: await loreBaseVisibility(pool, env) };
  } catch (error) {
    return {
      visibility: [],
      visibility_error: `Lore's Utopia token could not list its bases: ${describeFailure(error)}`,
    };
  }
}
