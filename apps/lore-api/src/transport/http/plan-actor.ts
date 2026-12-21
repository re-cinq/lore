import type { Request } from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Principal } from "./auth.js";

/** What a caller writes where a plan route asks who acts, to mean the signed-in person behind its token. */
export const SIGNED_IN_PERSON = "@me";

/** The fields of a plan route's payload that name who acts. */
const ACTOR_FIELDS = [
  "createdBy",
  "actor",
  "setBy",
  "approvedBy",
  "reopenedBy",
] as const;

/** Writes the signed-in person's GitHub login where a plan route's payload names who acts (specs/mcp-gateway-sign-in FR-061, FR-062). A person's people-gateway token acts under that person's name whatever the payload says, so nobody plans or approves as someone else from Claude; any other token of a person may write `@me`, and a token that is no person's is refused when it does. */
export function nameThePerson(request: Request, principal: Principal): void {
  const payload = request.payload as Record<string, unknown> | null;

  if (!payload || typeof payload !== "object") {
    return;
  }

  for (const field of ACTOR_FIELDS.filter((name) => name in payload)) {
    if (principal.peopleGateway || payload[field] === SIGNED_IN_PERSON) {
      payload[field] = loginOf(principal);
    }
  }
}

function loginOf(principal: Principal): string {
  const login = principal.user?.login;

  enforceTrue(login !== undefined, apiError(400), NO_PERSON);

  return login;
}

const NO_PERSON = `${SIGNED_IN_PERSON} names the signed-in person, and this token is no person's`;
