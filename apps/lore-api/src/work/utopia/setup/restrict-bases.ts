// The one-off pass that restricts, in place, the knowledge bases Lore set up before it created them restricted: same base id, sources, keys and documents.

import {
  UtopiaError,
  type KnowledgeBase,
  type UtopiaSession,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { StoredBase } from "../../../outbound/utopia/sources.js";

/** `restricted` with `unchanged`: Lore's token already listed the base restricted, so it was left as it was. `stays_open`: the workspace's default base, which Utopia keeps open. `lore_not_member`: the Lore person is not on the base's member list, or Lore's own token stopped reading the base once it was restricted and it was opened again (`reverted`). `timeout` and `no_answer`: the PATCH got no answer in time, none that could be read, or a 408, 429 or 5xx, so it may have been applied; Lore's token still reads the base, and with `pending` it still lists it open, so the route is run again in a minute. `lore_lost_access`: restricted, Lore's own token no longer reads it, and opening it again failed. */
export type RestrictOutcome =
  | "restricted"
  | "stays_open"
  | "refused"
  | "lore_not_member"
  | "timeout"
  | "no_answer"
  | "lore_lost_access";

export interface RestrictResult extends StoredBase {
  outcome: RestrictOutcome;
  /** Utopia's status and error code, or what went wrong in Lore's words: never the rest of Utopia's answer. */
  message?: string;
  /** The base was restricted, Lore's own token could not read it afterwards, and it was opened again under the same session. */
  reverted?: true;
  /** The base was already restricted before this run and was not patched. */
  unchanged?: true;
  /** The PATCH got no clear answer and Lore's token still lists the base open: the change may still land, so the route is run again in a minute. */
  pending?: true;
}

/** Who acts and who must keep reading: a person's session, admin of the bases; Lore's own session (`UTOPIA_TOKEN`) and the workspace it lists; and the email of the Utopia account behind that token. */
export interface RestrictBy {
  session: UtopiaSession;
  lore: UtopiaSession;
  workspaceId: string;
  loreEmail: string;
}

/** One base at a time, and a failure on one never stops the next. */
export async function restrictBases(
  by: RestrictBy,
  stored: StoredBase[],
  log: (line: string) => void = console.error,
): Promise<RestrictResult[]> {
  const results: RestrictResult[] = [];

  for (const base of stored) {
    results.push(await restrictOne({ by, log }, base));
  }

  return results;
}

interface Pass {
  by: RestrictBy;
  log: (line: string) => void;
}

/** Patched only when Lore's token lists it open and the Lore person is on its member list, then kept restricted only when Lore's token still lists it afterwards: so only a base this run itself restricted is ever opened again. */
async function restrictOne(
  pass: Pass,
  base: StoredBase,
): Promise<RestrictResult> {
  const skipped = await stateBefore(pass.by, base);

  if (skipped) {
    return skipped;
  }
  const patched = await patchRestricted(pass.by, base);

  return mayHaveChanged(patched) ? confirmLoreReads(pass, patched) : patched;
}

/** Nothing is changed before the PATCH, so a failure here is a plain refusal. */
async function stateBefore(
  by: RestrictBy,
  base: StoredBase,
): Promise<RestrictResult | null> {
  try {
    return await skipBefore(by, base);
  } catch (error) {
    return { ...base, outcome: "refused", message: describeFailure(error) };
  }
}

async function skipBefore(
  by: RestrictBy,
  base: StoredBase,
): Promise<RestrictResult | null> {
  const listed = await loreListing(by, base.kb_id);

  if (!listed) {
    return outOfLoreView(base);
  }

  if (listed.visibility === "restricted") {
    return { ...base, outcome: "restricted", unchanged: true };
  }

  return (await loreIsMember(by, base.kb_id))
    ? null
    : { ...base, outcome: "lore_not_member" };
}

function outOfLoreView(base: StoredBase): RestrictResult {
  return {
    ...base,
    outcome: "refused",
    message:
      "not listed for Lore's Utopia token in UTOPIA_WORKSPACE_ID, so Lore could not check that it still reads the base afterwards",
  };
}

async function patchRestricted(
  by: RestrictBy,
  base: StoredBase,
): Promise<RestrictResult> {
  try {
    await by.session.restrictKnowledgeBase(base.kb_id);

    return { ...base, outcome: "restricted" };
  } catch (error) {
    return failureOf(base, error);
  }
}

/** Only a status Utopia answered is a clear refusal: a PATCH with no answer, or none that could be read, may have been applied all the same. */
const MAY_HAVE_CHANGED = new Set<RestrictOutcome>([
  "restricted",
  "timeout",
  "no_answer",
]);

function mayHaveChanged(result: RestrictResult): boolean {
  return MAY_HAVE_CHANGED.has(result.outcome);
}

/** Lore's own token must still list the base; when it does not, or cannot tell, the base is opened again under the same session. */
async function confirmLoreReads(
  pass: Pass,
  result: RestrictResult,
): Promise<RestrictResult> {
  try {
    const listed = await loreListing(pass.by, result.kb_id);

    return listed
      ? settled(result, listed)
      : await reopen(pass, result, { outcome: "lore_not_member" });
  } catch (error) {
    return reopen(pass, result, {
      outcome: "refused",
      message: `Lore's Utopia token could not confirm it still reads the base: ${describeFailure(error)}`,
    });
  }
}

/** A clear 2xx stands. After an unclear PATCH, only a base Lore's token now lists restricted is confirmed; one still listed open is pending, since Utopia may apply the change later. */
function settled(
  result: RestrictResult,
  listed: KnowledgeBase,
): RestrictResult {
  if (result.outcome === "restricted") {
    return result;
  }

  if (listed.visibility === "restricted") {
    return { name: result.name, kb_id: result.kb_id, outcome: "restricted" };
  }

  return {
    ...result,
    pending: true,
    message: `${result.message ?? "no clear answer"}; Lore's Utopia token still lists the base open, so the change may still land: run the route again in a minute`,
  };
}

type Answer = Pick<RestrictResult, "outcome" | "message">;

async function reopen(
  pass: Pass,
  result: RestrictResult,
  answer: Answer,
): Promise<RestrictResult> {
  const base = { name: result.name, kb_id: result.kb_id };

  const { session } = pass.by;

  try {
    await session.openKnowledgeBase(base.kb_id);

    return { ...base, ...answer, reverted: true };
  } catch (error) {
    return lostAccess(pass, base, describeFailure(error));
  }
}

function lostAccess(
  pass: Pass,
  base: StoredBase,
  failure: string,
): RestrictResult {
  const message = `restricted, but Lore's Utopia token no longer reads it and opening it again failed (${failure}): add the Lore person to the base's members in Utopia, or open the base there`;

  pass.log(`[utopia] ${base.name} (${base.kb_id}) ${message}`);

  return { ...base, outcome: "lore_lost_access", message };
}

async function loreIsMember(by: RestrictBy, kbId: string): Promise<boolean> {
  const members = await by.session.listKnowledgeBaseMembers(kbId);
  const wanted = normalEmail(by.loreEmail);

  return members.some((member) => normalEmail(member.email) === wanted);
}

function normalEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The base as Lore's own token lists it in its workspace, if it does. */
async function loreListing(
  by: RestrictBy,
  kbId: string,
): Promise<KnowledgeBase | undefined> {
  const listed = await by.lore.listKnowledgeBases(by.workspaceId);

  return listed.find((kb) => kb.id === kbId);
}

function failureOf(base: StoredBase, error: unknown): RestrictResult {
  return {
    ...base,
    outcome: outcomeOf(error),
    message: describeFailure(error),
  };
}

/** Only a 4xx refusal is clear; a 408, a 429 or a 5xx may come after Utopia applied the change, like a lost answer. */
function outcomeOf(error: unknown): RestrictOutcome {
  if (!(error instanceof UtopiaError)) {
    return timedOut(error) ? "timeout" : "no_answer";
  }

  if (unclearStatus(error.status)) {
    return "no_answer";
  }

  return utopiaCodeOf(error) === "default_kb_open" ? "stays_open" : "refused";
}

function unclearStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/** fetch's own abort once the request's wait (`AbortSignal.timeout`) is over. */
function timedOut(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

/** Utopia's machine-readable error code in its answer, if it gave one. */
function utopiaCodeOf(error: UtopiaError): string | null {
  return /"code"\s*:\s*"([a-z0-9_]{1,64})"/.exec(error.body)?.[1] ?? null;
}

/** What a failed call to Utopia may be shown as: its status and error code, or that no answer came. Nothing else of the answer or the error, which can carry what was sent. */
export function describeFailure(error: unknown): string {
  if (!(error instanceof UtopiaError)) {
    return timedOut(error)
      ? "no answer from Utopia in time"
      : "no answer from Utopia";
  }
  const code = utopiaCodeOf(error);

  return code ? `${error.status}: ${code}` : String(error.status);
}
