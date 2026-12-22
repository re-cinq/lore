// A repository's agent secrets (specs/repository-secrets): a person with maintain on the repository lists the keys, sets one and removes one. The values go to the floor, which seals each for the cluster that will hold it; Lore stores none and answers none.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import {
  floorConfigured,
  isFloorProblem,
  type FloorProblem,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { apiError } from "@re-cinq/lore-shared/lib/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { PgAudit } from "@re-cinq/lore-shared/project/audit/audit-pg.js";
import { floorRepoSecrets } from "../../../work/repo-secrets/floor-repo-secrets.js";
import {
  deleteRepoSecret,
  listRepoSecrets,
  setRepoSecret,
  type RepoSecretAsker,
  type RepoSecretsDeps,
} from "../../../work/repo-secrets/repo-secrets.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { OkTrue } from "../../http/ok-schema.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";

/** What a Kubernetes Secret takes as a key. */
const SECRET_KEY = z.string().regex(/^[-._a-zA-Z0-9]{1,253}$/);
const MAX_VALUE_BYTES = 65_536;

const KeyParams = z.object({
  owner: z.string(),
  repo: z.string(),
  key: SECRET_KEY,
});

const SetBody = z
  .object({
    value: z
      .string()
      .min(1)
      .refine((value) => Buffer.byteLength(value, "utf8") <= MAX_VALUE_BYTES),
  })
  .strict();

const RepoSecretsSchema = z.object({
  secret_name: z.string(),
  available: z.boolean(),
  keys: z.array(
    z.object({
      key: z.string(),
      state: z.enum(["set", "setting", "removing", "failed"]),
      error: z.string().nullable(),
    }),
  ),
});

const ChangedSchema = z.object({
  ok: OkTrue,
  skipped_clusters: z.array(z.string()),
});

const MAINTAIN = { ...bearerScope("admin"), ...repoLevel("maintain") };

const LIST_OPTIONS = zodResponse(MAINTAIN, RepoSecretsSchema, {
  name: "RepoSecrets",
  description:
    "The repository's agent secrets: the keys of the Kubernetes Secret its agents read (`secret_name`), which an agent file names under `config.secrets`. Each key is `set`, `setting` or `removing` while a change is on its way to a cluster, or `failed` with the cluster's reason. No value is ever answered. `available` is false when no cluster can take a secret now. 503 `no_floor` on an install with no floor, or with a floor that has no secrets API.",
});

const SET_OPTIONS = zodResponse(
  {
    ...MAINTAIN,
    validate: {
      params: zodValidate(KeyParams),
      payload: zodValidate(SetBody),
    },
  },
  ChangedSchema,
  {
    name: "RepoSecretSet",
    status: 202,
    description:
      "Set one key of the repository's agent secrets, replacing the value it had. The value is handed to the floor, sealed for each cluster and written there within seconds; Lore stores none of it. `skipped_clusters` names the clusters that could not take it now. A key takes letters, digits, `-`, `_` and `.`; a value is up to 64 KiB. 409 with the reason when no cluster can take a secret. The change is recorded in the audit log by key, never by value.",
    errors: [400, 409],
  },
);

const DELETE_OPTIONS = zodResponse(
  { ...MAINTAIN, validate: { params: zodValidate(KeyParams) } },
  ChangedSchema,
  {
    name: "RepoSecretDeleted",
    status: 202,
    description:
      "Remove one key of the repository's agent secrets from every cluster. An agent whose file still names the key cannot start until the key is set again or the entry is removed.",
    errors: [400],
  },
);

const productionDeps = (pool: Pool): RepoSecretsDeps => ({
  floor: floorRepoSecrets(),
  audit: new PgAudit(pool),
});

type DepsOf = (pool: Pool) => RepoSecretsDeps;

type Serve = (
  deps: RepoSecretsDeps,
  request: Request,
  h: ResponseToolkit,
) => Promise<ResponseObject>;

const PATH = "/api/repos/{owner}/{repo}/secrets";
const KEY_PATH = `${PATH}/{key}`;

/** The three routes of the Secrets card on a repository's Settings page. */
export function repoSecretsRoutes(
  getPool: () => Pool | null,
  depsOf: DepsOf = productionDeps,
): ServerRoute[] {
  const handlerOf = (serve: Serve) =>
    withPool(getPool, (pool, request, h) =>
      withFloor(depsOf, pool, (deps) => serve(deps, request, h)),
    );

  return [
    routeOf("GET", PATH, LIST_OPTIONS, handlerOf(list)),
    routeOf("PUT", KEY_PATH, SET_OPTIONS, handlerOf(set)),
    routeOf("DELETE", KEY_PATH, DELETE_OPTIONS, handlerOf(remove)),
  ];
}

function routeOf(
  method: "GET" | "PUT" | "DELETE",
  path: string,
  options: ServerRoute["options"],
  handler: ServerRoute["handler"],
): ServerRoute {
  return { method, path, options, handler };
}

// A refusal of the floor's is the person's to read: a 409 says why no cluster can take the secret, and a 404 is a floor from before it had these routes.
async function withFloor(
  depsOf: DepsOf,
  pool: Pool,
  serve: (deps: RepoSecretsDeps) => Promise<ResponseObject>,
): Promise<ResponseObject> {
  enforceTrue(floorConfigured(), apiError(503), "no_floor");

  return serve(depsOf(pool)).catch((error: unknown) => {
    throw isFloorProblem(error) ? refusalOf(error) : error;
  });
}

async function list(
  deps: RepoSecretsDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  return h.response(await listRepoSecrets(deps, repoOf(request)));
}

async function set(
  deps: RepoSecretsDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { value } = request.payload as z.infer<typeof SetBody>;
  const done = await setRepoSecret(deps, repoOf(request), askerOf(request), {
    key: request.params.key,
    value,
  });

  return h.response({ ok: true, ...done }).code(202);
}

async function remove(
  deps: RepoSecretsDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const done = await deleteRepoSecret(
    deps,
    repoOf(request),
    askerOf(request),
    request.params.key,
  );

  return h.response({ ok: true, ...done }).code(202);
}

function refusalOf(problem: FloorProblem): unknown {
  if (problem.status === 409) {
    return apiError(409)(problem.detail ?? problem.title);
  }

  return problem.status === 404 ? apiError(503)("no_floor") : problem;
}

const repoOf = (request: Request): string =>
  `${request.params.owner}/${request.params.repo}`;

function askerOf(request: Request): RepoSecretAsker {
  const { user } = principalOf(request);

  return user ? { login: user.login } : null;
}
