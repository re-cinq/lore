// The one error every SDK method rejects with (specs/lore-sdk FR-016, FR-017).

import type { OperationRef } from "./routes.js";

export type LoreErrorCode =
  | "not_configured"
  | "bad_request"
  | "unauthorized"
  | "insufficient_scope"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "too_large"
  | "rate_limited"
  | "not_implemented"
  | "no_floor"
  | "unavailable"
  | "unreachable"
  | "bad_response"
  | "context_builder_off"
  | "context_builder_failed";

export interface LoreErrorFields {
  code: LoreErrorCode;
  message: string;
  status?: number;
  reason?: string;
  retryAfterSeconds?: number;
}

export class LoreError extends Error {
  readonly code: LoreErrorCode;
  /** The HTTP status Lore answered with; absent when it did not answer. */
  readonly status?: number;
  /** Lore's own word for the refusal (`insufficient scope`, `issue_closed`), when it gave one. */
  readonly reason?: string;
  readonly retryAfterSeconds?: number;

  constructor(fields: LoreErrorFields) {
    super(fields.message);
    this.name = "LoreError";
    this.code = fields.code;
    this.status = fields.status;
    this.reason = fields.reason;
    this.retryAfterSeconds = fields.retryAfterSeconds;
  }
}

/** A precondition, in the shape of Lore's own `enforceTrue`: when it does not hold, the call throws what `errorType` builds from the message. */
export function enforceTrue(
  condition: unknown,
  errorType: (message: string) => Error,
  errorMessage: string,
): asserts condition {
  if (condition) {
    return;
  }
  throw errorType(errorMessage);
}

/** The factory `enforceTrue` takes for a LoreError of one code. */
export function loreError(
  code: LoreErrorCode,
  fields: Omit<LoreErrorFields, "code" | "message"> = {},
): (message: string) => LoreError {
  return (message) => new LoreError({ ...fields, code, message });
}

export interface RefusedAnswer {
  status: number;
  body: unknown;
  retryAfter: string | null;
}

/** What lore-api's bearer check says when a token lacks the route's scope (`apps/lore-api/src/transport/http/bearer-scope.ts`). */
const INSUFFICIENT_SCOPE = "insufficient scope";

const CODE_OF_STATUS: Record<number, LoreErrorCode> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "too_large",
  429: "rate_limited",
  501: "not_implemented",
};

/** The error for an answer outside 2xx. lore-api refuses with `{ error }` or with a problem document `{ title, detail }`; either names the reason. */
export function refusalOf(
  operation: OperationRef,
  { status, body, retryAfter }: RefusedAnswer,
): LoreError {
  const reason = reasonOf(body);

  return new LoreError({
    code: codeOf(status, reason),
    status,
    reason,
    retryAfterSeconds: status === 429 ? secondsOf(retryAfter) : undefined,
    message: `${describe(operation)} answered ${status}${reason ? `: ${reason}` : ""}`,
  });
}

export function describe({ method, path }: OperationRef): string {
  return `${method.toUpperCase()} ${path}`;
}

function codeOf(status: number, reason: string | undefined): LoreErrorCode {
  if (status === 403 && reason === INSUFFICIENT_SCOPE) {
    return "insufficient_scope";
  }

  if (status === 503 && reason === "no_floor") {
    return "no_floor";
  }

  return CODE_OF_STATUS[status] ?? "unavailable";
}

function reasonOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const { error, title } = body as { error?: unknown; title?: unknown };
  const reason = typeof error === "string" ? error : title;

  return typeof reason === "string" ? reason : undefined;
}

function secondsOf(retryAfter: string | null): number | undefined {
  const seconds = retryAfter?.trim() ? Number(retryAfter) : Number.NaN;

  return Number.isFinite(seconds) ? seconds : undefined;
}
