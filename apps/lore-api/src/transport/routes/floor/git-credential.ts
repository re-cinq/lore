import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import Boom from "@hapi/boom";
import type { Pool } from "pg";
import { z } from "zod";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import { reviewBelowWriteOn } from "@re-cinq/lore-shared/loops/review-below-write.js";
import {
  githubHost,
  githubHostPattern,
} from "@re-cinq/lore-shared/github-host.js";
import {
  zodResponse,
  type DeclaredErrorStatus,
} from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import {
  configuredTokens,
  isOnboarded,
  liveFloorGitCredentialDeps,
  podPermissions,
  type Access,
  type FloorGitCredentialDeps,
  type GitCredentialMint,
  type RecordedRunStart,
  type RepoRecord,
} from "./git-credential-deps.js";

export {
  configuredTokens,
  isOnboarded,
  podPermissions,
  type FloorGitCredentialDeps,
  type GitCredentialMint,
  type RecordedRunStart,
  type RepoRecord,
};

const FloorGitCredentialBody = z.object({
  repoUrl: z.string().min(1),
  access: z.enum(["read", "write"]),
  /** The floor's run and visit asking; an older floor sends neither (`specs/visit-gateway-token` FR-047). */
  runId: z.string().min(1).optional(),
  visitId: z.string().min(1).optional(),
});

const GitCredentialPair = z.object({
  username: z.string(),
  password: z.string(),
});

const ROUTE_DOC = {
  name: "FloorGitCredential",
  description:
    "A freshly minted installation token for the requested repo, as the git credential-helper username/password pair",
  errors: [400, 401, 403, 404] as DeclaredErrorStatus[],
};

/** The git-credential provider an external floor engine asks for a repo token; its own shared bearer (`FLOOR_GIT_CREDENTIAL_TOKEN`) is the auth, so no bearer scope applies. Served only to callers inside the cluster: a request that came through the ingress is answered 404. */
export function floorGitCredentialRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/floor/git-credential",
    options: zodResponse(
      {
        auth: false,
        ext: { onPreAuth: { method: inClusterOnly } },
        validate: { payload: zodValidate(FloorGitCredentialBody) },
      },
      GitCredentialPair,
      ROUTE_DOC,
    ),
    handler: (request, h) => serveFloorGitCredential(getPool, request, h),
  };
}

/** Answers a proxied request as if the route did not exist, before its bearer or body is read. */
function inClusterOnly(request: Request, h: ResponseToolkit): symbol {
  if (cameThroughProxy(request.headers)) {
    throw Boom.notFound();
  }

  return h.continue;
}

/** Headers an ingress controller or load balancer adds to every request it passes on. The floor calls lore-api's Service directly and sends none of them. */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip", "forwarded"];

/** True when the request reached lore-api through a proxy such as the public ingress rather than straight from inside the cluster. */
export function cameThroughProxy(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  return PROXY_HEADERS.some((name) => headers[name] !== undefined);
}

async function serveFloorGitCredential(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const body = request.payload as z.infer<typeof FloorGitCredentialBody>;
  const result = await handleFloorGitCredential(
    liveFloorGitCredentialDeps(getPool),
    extractBearer(request.headers.authorization) ?? "",
    body,
  );

  if (result.code !== 200) {
    // A refusal is a handled answer, so nothing else records it; every Otto pod died in init for a day before anyone saw the 403 behind the floor's 502.
    console.warn(
      `[git-credential] refused ${result.code} ${result.body.error} for ${body.repoUrl} (${body.access})`,
    );
  }

  return h.response(result.body).code(result.code);
}

export type FloorGitCredentialResult =
  | { code: 200; body: { username: string; password: string } }
  | { code: 400 | 401 | 403 | 503; body: { error: string } };

export async function handleFloorGitCredential(
  deps: FloorGitCredentialDeps,
  bearer: string,
  body: z.infer<typeof FloorGitCredentialBody>,
): Promise<FloorGitCredentialResult> {
  const repo = repoOfUrl(body.repoUrl);
  const denied =
    refusal(deps.tokens, bearer, repo) ?? (await repoGate(deps, repo));

  if (denied) {
    return denied;
  }

  return mintForAllowedCaller(deps, repo!, body);
}

/** `owner/name` of a repository url on the configured GitHub host (optional `.git` and trailing slash), or null for any other host or shape. */
export function repoOfUrl(
  repoUrl: string,
  host: string = githubHost(),
): string | null {
  const match = new RegExp(
    `^https://${githubHostPattern(host)}/([^/\\s]+)/([^/\\s]+?)(?:\\.git)?/?$`,
  ).exec(repoUrl);

  return match ? `${match[1]}/${match[2]}` : null;
}

function refusal(
  tokens: string[],
  bearer: string,
  repo: string | null,
): FloorGitCredentialResult | null {
  if (tokens.length === 0) {
    return { code: 503, body: { error: "not-configured" } };
  }

  if (!bearer || !tokens.some((token) => secretEquals(bearer, token))) {
    return { code: 401, body: { error: "bad-token" } };
  }

  return repo ? null : { code: 400, body: { error: "not-a-github-repo-url" } };
}

async function repoGate(
  deps: FloorGitCredentialDeps,
  repo: string | null,
): Promise<FloorGitCredentialResult | null> {
  if (!repo || !(await deps.isOnboarded(repo))) {
    return { code: 403, body: { error: "repo-not-onboarded" } };
  }

  return (await deps.identityRefused?.(repo))
    ? { code: 403, body: { error: "repo-identity-unresolved" } }
    : null;
}

async function mintForAllowedCaller(
  deps: FloorGitCredentialDeps,
  repo: string,
  body: z.infer<typeof FloorGitCredentialBody>,
): Promise<FloorGitCredentialResult> {
  const record = (await deps.repoRecord?.(repo)) ?? null;
  const ctx: StarterCheckContext = { deps, repo, body, record };
  const gated = await starterGate(ctx);

  if ("code" in gated) {
    return gated;
  }
  const password = await mintTokenForCaller(ctx, gated.access);

  if (password === null) {
    return refuse403("run_not_active");
  }
  await deps.audit({ repo, access: gated.access, actor: "floor" });

  return { code: 200, body: { username: "x-access-token", password } };
}

async function mintTokenForCaller(
  ctx: StarterCheckContext,
  access: Access,
): Promise<string | null> {
  const { runId, visitId } = ctx.body;
  const { handover, mintExpiring } = ctx.deps;
  const repoId = repoIdOf(ctx.record);

  if (!runId || !handover || !mintExpiring) {
    return ctx.deps.mint(ctx.repo, access, repoId);
  }
  const minted = await mintExpiring(ctx.repo, access, repoId);
  const id = await handover.store({ runId, visitId, ...minted });
  const outcome = await handover.settle(id, () => isRunActive(ctx.deps, runId));

  return outcome === "marked" ? null : minted.token;
}

interface StarterCheckContext {
  deps: FloorGitCredentialDeps;
  repo: string;
  body: z.infer<typeof FloorGitCredentialBody>;
  record: RepoRecord | null;
}

/** Checks a run in order: its start is recorded (FR-219), names this repository (FR-184), is active (FR-188), its visit has not ended (FR-189), then its starter (FR-081, FR-082, FR-210, FR-211, FR-213). Without a runId (an older floor) it lets the request through and logs the repository. */
async function starterGate(
  ctx: StarterCheckContext,
): Promise<FloorGitCredentialResult | { access: Access }> {
  const { runId } = ctx.body;

  if (!runId || !ctx.deps.runStart) {
    console.warn(
      `[git-credential] no runId sent for ${ctx.repo}; starter unchecked`,
    );

    return { access: ctx.body.access };
  }
  const start = await ctx.deps.runStart(runId);

  if (!start) {
    return refuse403("run_start_unknown");
  }
  const runDenied = await runAndVisitRefusal(ctx, runId, start);

  return runDenied ?? checkStarterWrite(ctx, runId, start);
}

async function runAndVisitRefusal(
  ctx: StarterCheckContext,
  runId: string,
  start: RecordedRunStart,
): Promise<FloorGitCredentialResult | null> {
  if (!sameRunRepo(ctx.record, start)) {
    return refuse403("run_repo_mismatch");
  }

  if (!(await isRunActive(ctx.deps, runId))) {
    return refuse403("run_not_active");
  }

  return (await isVisitActive(ctx.deps, ctx.body.visitId, runId))
    ? null
    : refuse403("visit_ended");
}

function sameRunRepo(
  record: RepoRecord | null,
  start: RecordedRunStart,
): boolean {
  return record?.githubId == null || start.githubRepoId === record.githubId;
}

async function isRunActive(
  deps: FloorGitCredentialDeps,
  runId: string,
): Promise<boolean> {
  return deps.runOpen ? deps.runOpen(runId) : true;
}

async function isVisitActive(
  deps: FloorGitCredentialDeps,
  visitId: string | undefined,
  runId: string,
): Promise<boolean> {
  if (!visitId || !deps.visitOpenFor) {
    return true;
  }

  return deps.visitOpenFor(visitId, runId);
}

async function checkStarterWrite(
  ctx: StarterCheckContext,
  runId: string,
  start: RecordedRunStart,
): Promise<FloorGitCredentialResult | { access: Access }> {
  if (await starterMayWrite(ctx.deps, ctx.repo, start)) {
    return { access: ctx.body.access };
  }

  if (eventAllowsReadBelowWrite(start, ctx.record)) {
    return { access: "read" };
  }
  await ctx.deps.cancelRun?.(runId);

  return refuse403("starter_below_write");
}

const WRITE_LEVELS = new Set(["write", "maintain", "admin"]);

async function starterMayWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  start: RecordedRunStart,
): Promise<boolean> {
  if (start.startKind === "schedule") {
    return true;
  }

  return start.actorGithubId === null
    ? false
    : actorMayWrite(deps, repo, start.actorGithubId);
}

/** Lore's own App counts as write: GitHub answers `none` when asked for a bot's level as a collaborator. */
async function actorMayWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  actorGithubId: number,
): Promise<boolean> {
  if (await deps.isLoreApp?.(repo, actorGithubId)) {
    return true;
  }

  if (!deps.permissionOf) {
    return false;
  }

  return WRITE_LEVELS.has(await deps.permissionOf(repo, actorGithubId));
}

function eventAllowsReadBelowWrite(
  start: RecordedRunStart,
  record: RepoRecord | null,
): boolean {
  return start.startKind === "event" && reviewBelowWriteOn(record?.settings);
}

const refuse403 = (error: string): FloorGitCredentialResult => ({
  code: 403,
  body: { error },
});

function repoIdOf(record: RepoRecord | null): number | undefined {
  return record?.githubId ?? undefined;
}
