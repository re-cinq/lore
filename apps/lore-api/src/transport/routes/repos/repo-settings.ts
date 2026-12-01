import { insertEvent, type PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { storedBlock } from "@re-cinq/lore-shared/project/settings/settings-sql.js";
import { DigestSettingsSchema } from "@re-cinq/lore-shared/models/digest-settings.js";
import { withPool } from "../with-pool.js";
import { OkSchema } from "../../http/ok-schema.js";
import {
  AutoMergeSettingsSchema,
  ImplementationLoopSettingsSchema,
  PublicMirrorSchema,
  ReleaseSettingsSchema,
} from "@re-cinq/lore-shared/models/repo-settings.js";
import { enforcedBaseImageChange, saveAudited } from "./repo-base-image.js";
import { enforceNotAMirror } from "../../../work/repo/enforce-not-a-mirror.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import { KnowledgeBackendSchema } from "@re-cinq/lore-shared/knowledge-backend.js";
import { isMaxOpenPrs } from "@re-cinq/lore-shared/loops/implementation-loop-max-open-prs.js";

const RepoSettingsBody = z.object({
  team: z.string().nullable().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

type RepoSettingsBody = z.infer<typeof RepoSettingsBody>;

export function repoSettingsRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "PUT",
    path: "/api/repos/{owner}/{repo}/settings",
    options: zodResponse(
      {
        ...bearerScope("admin"),
        ...repoLevel("admin"),
        validate: { payload: zodValidate(RepoSettingsBody) },
      },
      OkSchema,
      {
        name: "RepoSettingsSaved",
        description: "The repo settings were written",
      },
    ),
    handler: withPool(getPool, serveRepoSettings),
  };
}

/** One repo's settings. Cross-repo links are bidirectional, so writing them here also updates the repo on the other side of the link. */
async function serveRepoSettings(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const body = request.payload as RepoSettingsBody;
  const stored = await loadRepoRow(pool, repo);
  const change = enforcedBaseImageChange(
    body.settings?.base_image,
    stored.base_image,
  );

  const actor = principalOf(request).user?.login ?? "service";

  await enforcePatchValid(pool, repo, body);
  await saveAudited(pool, { repo, change, actor }, (db) =>
    applyRepoUpdates(db, repo, body),
  );
  await handleTeamChange(pool, repo, body.team, stored.team);

  return h.response({ ok: true });
}

async function handleTeamChange(
  pool: Pool,
  repo: string,
  bodyTeam: string | null | undefined,
  existingTeam: string | null,
): Promise<void> {
  // A changed team strands legacy org_shared chunk rows — signal the Floor to relocate them now (nightly reindex is the safety net).
  if (bodyTeam !== undefined && (bodyTeam || null) !== existingTeam) {
    await notifyTeamChanged(pool, repo);
  }
}

async function enforcePatchValid(
  pool: Pool,
  repo: string,
  body: RepoSettingsBody,
): Promise<void> {
  enforceBodyInvariants(body);
  await enforceMirrorValid(
    new PgSettings(pool),
    repo,
    body.settings?.public_mirror,
  );
}

function enforceBodyInvariants(body: RepoSettingsBody): void {
  enforceNoDarkFactory(body);
  enforceDigestValid(
    (body.settings as { digest?: unknown } | undefined)?.digest,
  );
  enforceReleaseValid(body.settings?.release);
  enforceLoopSettingsValid(body);
  const contextBackend = KnowledgeBackendSchema.optional();

  enforceTrue(
    contextBackend.safeParse(body.settings?.context_backend).success,
    apiError(400),
    "context_backend must be lore, utopia or both",
  );
}

function enforceLoopSettingsValid(body: RepoSettingsBody): void {
  const autoMerge = AutoMergeSettingsSchema.optional();

  enforceTrue(
    autoMerge.safeParse(body.settings?.auto_merge).success,
    apiError(400),
    "auto_merge.enabled must be a boolean and auto_merge.min_age_hours a whole number of hours, 0 or more",
  );
  enforceImplementationLoopValid(body.settings?.implementation_loop);
}

/** The block's open pull request cap is checked on its own first, so a refused cap is named rather than reported as a bad max_parallel. */
function enforceImplementationLoopValid(block: unknown): void {
  const maxOpenPrs = (block as { max_open_prs?: unknown } | undefined)
    ?.max_open_prs;
  const implementationLoop = ImplementationLoopSettingsSchema.optional();

  enforceTrue(
    maxOpenPrs === undefined || maxOpenPrs === null || isMaxOpenPrs(maxOpenPrs),
    apiError(400),
    "implementation_loop.max_open_prs must be a whole number from 1 to 20, or null for no limit",
  );
  enforceTrue(
    implementationLoop.safeParse(block).success,
    apiError(400),
    "implementation_loop.max_parallel must be a whole number from 1 to 5",
  );
}

function enforceNoDarkFactory(body: RepoSettingsBody): void {
  enforceTrue(
    body.settings?.dark_factory === undefined,
    apiError(400),
    "dark_factory settings were removed on 2026-10-02",
  );
}

interface StoredRepo {
  team: string | null;
  base_image: string | null;
}

/** The stored team and base image of a repo, refusing when the repo was never onboarded. */
async function loadRepoRow(pool: Pool, repo: string): Promise<StoredRepo> {
  const { rows } = await pool.query<StoredRepo>(
    `SELECT team, settings->'base_image' AS base_image FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  enforceTrue(rows.length !== 0, apiError(404), "Repo not found");

  return { team: rows[0].team, base_image: rows[0].base_image ?? null };
}

/** The digest block is read by a station with no user in front of it, so a malformed one (a weekday of 9, a time of "9am") is refused here rather than stored (specs/daily-digest FR1). */
function enforceDigestValid(digest: unknown): void {
  // null clears the block under the route's `||` merge; only a block that is there is checked.
  if (digest === undefined || digest === null) {
    return;
  }
  const parsed = DigestSettingsSchema.safeParse(digest);

  enforceTrue(
    parsed.success,
    apiError(400),
    `invalid digest settings: ${digestIssues(parsed.error?.issues ?? [])}`,
  );
}

function digestIssues(
  issues: Array<{ path: PropertyKey[]; message: string }>,
): string {
  return issues
    .map(({ path, message }) => `${path.join(".")} ${message}`)
    .join("; ");
}

/** A null block clears it under the route's merge; only a block that is there is checked. */
function enforceReleaseValid(release: unknown): void {
  if (release === undefined || release === null) {
    return;
  }
  const parsed = ReleaseSettingsSchema.safeParse(release);

  enforceTrue(
    parsed.success,
    apiError(400),
    `invalid release settings: ${digestIssues(parsed.error?.issues ?? [])}`,
  );
}

/** The public mirror is a repo's own private/public pair, never a chain. */
async function enforceMirrorValid(
  settings: PgSettings,
  repo: string,
  mirror: unknown,
): Promise<void> {
  if (mirror === undefined || mirror === null) {
    return;
  }
  const mirrorName = enforceMirrorShape(repo, mirror);

  await enforceNotAMirror(settings, repo);
  await enforceMirrorIsFree(settings, repo, mirrorName);
  enforceTrue(
    !hasPublicMirror((await settings.record(mirrorName))?.settings),
    apiError(400),
    `${mirrorName} has a public mirror of its own`,
  );
}

function enforceMirrorShape(repo: string, mirror: unknown): string {
  enforceTrue(
    PublicMirrorSchema.safeParse(mirror).success,
    apiError(400),
    "public_mirror must be owner/name",
  );
  const mirrorName = String(mirror);

  enforceTrue(
    mirrorName.toLowerCase() !== repo.toLowerCase(),
    apiError(400),
    "public_mirror cannot be the repo itself",
  );

  return mirrorName;
}

async function enforceMirrorIsFree(
  settings: PgSettings,
  repo: string,
  mirrorName: string,
): Promise<void> {
  const ownerOfMirror = await settings.mirrorOwner(mirrorName);

  enforceTrue(
    ownerOfMirror === null ||
      ownerOfMirror.toLowerCase() === repo.toLowerCase(),
    apiError(400),
    `${mirrorName} is already the public mirror of ${ownerOfMirror}`,
  );
}

function hasPublicMirror(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  return typeof settings?.public_mirror === "string";
}

/** Writes the columns this patch touched; a patch that names none is a client error. */
async function applyRepoUpdates(
  pool: PgPool,
  repo: string,
  body: RepoSettingsBody,
): Promise<void> {
  const { updates, values } = repoUpdateClauses(body);

  enforceTrue(updates.length !== 0, apiError(400), "No fields to update");
  values.push(repo);
  await pool.query(
    `UPDATE lore.repos SET ${updates.join(", ")} WHERE full_name = $${values.length}`,
    values,
  );
}

function repoUpdateClauses(body: RepoSettingsBody): {
  updates: string[];
  values: unknown[];
} {
  const updates: string[] = [];
  const values: unknown[] = [];

  if (body.team !== undefined) {
    values.push(body.team || null);
    updates.push(`team = $${values.length}`);
  }

  if (body.settings !== undefined) {
    updates.push(`settings = ${settingsMerge(body.settings, values)}`);
  }

  return { updates, values };
}

/** Merge, not replace: the column carries settings this route never sees. A block whose switch the Loops tab owns merges one level deeper, so the settings page saving its other keys keeps the switch as it was, and the switch keeps them. A block sent as null still clears it. */
function settingsMerge(
  settings: NonNullable<RepoSettingsBody["settings"]>,
  values: unknown[],
): string {
  const deep = SWITCHED_BLOCKS.filter((block) => isObject(settings[block]));
  const rest = Object.fromEntries(
    Object.entries(settings).filter(([key]) => !deep.includes(key)),
  );

  values.push(JSON.stringify(rest));

  return deep.reduce((merged, block) => {
    values.push(JSON.stringify(settings[block]));

    return `(${merged}) || jsonb_build_object('${block}', ${storedBlock(block)} || $${values.length}::jsonb)`;
  }, `COALESCE(settings, '{}') || $${values.length}::jsonb`);
}

/** The settings blocks that hold a loop's switch beside the settings page's own keys. */
const SWITCHED_BLOCKS = [
  "auto_merge",
  "digest",
  "implementation_loop",
  "release",
];

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

async function notifyTeamChanged(pool: Pool, repo: string): Promise<void> {
  try {
    // Shared writer, not a hand-rolled INSERT — it fans the event out to its subscribers.
    await insertEvent(pool, {
      eventName: "internal.repo.team_changed",
      source: "internal",
      params: { repo },
    });
  } catch (err) {
    console.error(
      `[settings] team_changed event insert failed for ${repo} (legacy rows stay in org_shared until the next team change):`,
      err,
    );
  }
}
