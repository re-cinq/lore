/** Declarative response bodies for the OpenAPI generator (ADR-035). */

import type { RouteOptions } from "@hapi/hapi";
import type { ZodType } from "zod";

/** Error statuses a route declares beyond the universal auth/rate-limit set. */
export type DeclaredErrorStatus = 400 | 401 | 403 | 404 | 409 | 413;

/** A route that answers its refusals as problem documents of its own (RFC 9457) rather than the shared `Error` body. */
export interface ProblemResponses {
  /** Component name the problem schema is registered under. */
  name: string;
  schema: ZodType;
  /** What each status the route answers with a problem document means there. */
  statuses: Record<number, string>;
  /** Statuses that hapi itself can also answer, with the shared `Error` body as `application/json`. */
  plain?: number[];
  /** What a problem document of any status not listed means, such as a refusal the route relays: published as the `default` response. */
  otherwise?: string;
}

/** An `auth: false` route that checks a bearer of its own, not a Lore API token: published as its own security scheme, required on its operation. */
export interface OwnBearer {
  /** The security scheme's name in the document. */
  scheme: string;
  description: string;
}

export interface OpenApiResponseMeta {
  schema: ZodType;
  /** Component name registered in the OpenAPI schema. */
  name: string;
  status: number;
  description: string;
  errors: DeclaredErrorStatus[];
  /** The response media type; `application/json` unless the route streams (`text/event-stream`). */
  contentType: string;
  problems?: ProblemResponses;
  ownBearer?: OwnBearer;
}

export interface ZodResponseOptions {
  name: string;
  status?: number;
  description?: string;
  errors?: DeclaredErrorStatus[];
  contentType?: string;
  problems?: ProblemResponses;
  ownBearer?: OwnBearer;
}

/** Merge a success-response contract onto a route's options. */
export function zodResponse<T extends Pick<RouteOptions, "auth" | "plugins">>(
  base: T,
  schema: ZodType,
  opts: ZodResponseOptions,
): T {
  const meta: OpenApiResponseMeta = {
    schema,
    name: opts.name,
    status: opts.status ?? 200,
    description: opts.description ?? "Successful response",
    errors: opts.errors ?? [],
    contentType: opts.contentType ?? "application/json",
    problems: opts.problems,
    ownBearer: opts.ownBearer,
  };

  return {
    ...base,
    plugins: { ...(base.plugins as Record<string, unknown>), openapi: meta },
  };
}

/** Recover the contract stamped by {@link zodResponse}, or undefined. */
export function getResponseMeta(
  plugins: unknown,
): OpenApiResponseMeta | undefined {
  const entry = (plugins as Record<string, unknown> | undefined)?.["openapi"];

  return entry && typeof entry === "object" && "schema" in entry
    ? (entry as OpenApiResponseMeta)
    : undefined;
}
