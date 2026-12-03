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
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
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
  FloorGitCredentialBody,
  refuse403,
  type FloorGitCredentialRequest,
  type FloorGitCredentialResult,
} from "./git-credential-body.js";
import {
  isRunActive,
  starterGate,
  type Allowed,
  type StarterCheckContext,
} from "./git-credential-starter-gate.js";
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

export type { FloorGitCredentialResult };

export {
  configuredTokens,
  isOnboarded,
  podPermissions,
  type FloorGitCredentialDeps,
  type GitCredentialMint,
  type RecordedRunStart,
  type RepoRecord,
};

const GitCredentialPair = z.object({
  username: z.string(),
  password: z.string(),
});

const ROUTE_DOC = {
  name: "FloorGitCredential",
  description:
    "A freshly minted installation token for the requested repo, as the git credential-helper username/password pair",
  errors: [400, 401, 403, 404, 409] as DeclaredErrorStatus[],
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
export function inClusterOnly(request: Request, h: ResponseToolkit): symbol {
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
  const body = request.payload as FloorGitCredentialRequest;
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

export async function handleFloorGitCredential(
  deps: FloorGitCredentialDeps,
  bearer: string,
  body: FloorGitCredentialRequest,
): Promise<FloorGitCredentialResult> {
  const repo = repoOfUrl(body.repoUrl);
  const denied =
    refusal(deps.tokens, bearer, repo) ??
    (await repoGate(deps, repo).catch(answerInstallationRefusal));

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
  body: FloorGitCredentialRequest,
): Promise<FloorGitCredentialResult> {
  const record = (await deps.repoRecord?.(repo)) ?? null;
  const ctx: StarterCheckContext = { deps, repo, body, record };

  return mintForGatedCaller(ctx).catch(answerInstallationRefusal);
}

const INSTALLATION_REFUSALS = [
  "organization_not_connected",
  "installation_suspended",
] as const;

/** FR-593: a missing (FR-591) or suspended (FR-592) installation, refused by the identity check or by the mint, is answered 409 with its name, so the run's log says why no credential was issued; any other error is thrown on. */
function answerInstallationRefusal(
  error: unknown,
): Promise<FloorGitCredentialResult> {
  const message = error instanceof Error ? error.message : "";
  const name = INSTALLATION_REFUSALS.find((n) => message.startsWith(`${n}:`));

  return name
    ? Promise.resolve({ code: 409, body: { error: name } })
    : Promise.reject(error);
}

async function mintForGatedCaller(
  ctx: StarterCheckContext,
): Promise<FloorGitCredentialResult> {
  const gated = await starterGate(ctx);

  if ("code" in gated) {
    return gated;
  }
  const password = await mintTokenForCaller(ctx, gated.access);

  if (password === null) {
    return refuse403("run_not_active");
  }
  await auditIssue(ctx, gated);

  return { code: 200, body: { username: "x-access-token", password } };
}

/** Records the mint; one issued on the floor's word that its schedule started the run also names that schedule, in the audit row and in the log. */
async function auditIssue(
  { deps, repo, body }: StarterCheckContext,
  { access, floorSchedule }: Allowed,
): Promise<void> {
  if (floorSchedule === undefined) {
    return deps.audit({ repo, access, actor: "floor" });
  }
  console.warn(
    `[git-credential] issued ${access} for ${repo} to run ${JSON.stringify(body.runId)}, which has no recorded start: the floor says its schedule ${JSON.stringify(floorSchedule)} started it`,
  );

  return deps.audit({ repo, access, actor: "floor", floorSchedule });
}

async function mintTokenForCaller(
  ctx: StarterCheckContext,
  access: Access,
): Promise<string | null> {
  const { runId, visitId } = ctx.body;
  const { handover, mintExpiring } = ctx.deps;
  const repoId = repoIdOf(ctx.record);

  if (!handover || !mintExpiring) {
    return requireMintedToken(
      await ctx.deps.mint(ctx.repo, access, repoId),
      ctx.repo,
    );
  }
  const minted = await mintExpiring(ctx.repo, access, repoId);

  requireMintedToken(minted.token, ctx.repo);
  const id = await handover.store({ runId, visitId, ...minted });
  const outcome = await handover.settle(id, () => isRunActive(ctx.deps, runId));

  return outcome === "marked" ? null : minted.token;
}

function requireMintedToken(token: string, repo: string): string {
  enforceTrue(
    token.trim().length > 0,
    Error,
    `GitHub minted an empty installation token for ${repo}; check GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY and GITHUB_APP_INSTALLATION_ID`,
  );

  return token;
}

function repoIdOf(record: RepoRecord | null): number | undefined {
  return record?.githubId ?? undefined;
}
