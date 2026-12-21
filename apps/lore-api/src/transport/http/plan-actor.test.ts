import { describe, expect, it } from "vitest";
import type { Request } from "@hapi/hapi";
import type { Principal } from "./auth.js";
import { nameThePerson } from "./plan-actor.js";

const ANA = {
  githubId: 7,
  login: "ana",
  name: "Ana",
  avatarUrl: null,
  repos: [],
  startedAt: "2026-12-21T09:00:00.000Z",
  expiresAt: null,
};
const ANAS_SESSION: Principal = {
  scopes: ["admin"],
  user: ANA,
  tokenHash: "h",
};
const ANA_THROUGH_THE_GATEWAY: Principal = {
  ...ANAS_SESSION,
  peopleGateway: true,
};
const A_SERVICE: Principal = { scopes: ["write"], user: null, tokenHash: "s" };

describe("who a plan route's payload names as acting", () => {
  it("is the signed-in person for a people-gateway token, whatever the payload says, on every field that names who acts", () => {
    expect(
      named(ANA_THROUGH_THE_GATEWAY, {
        createdBy: "ben",
        actor: "planning-agent",
        setBy: "@me",
        approvedBy: "rita",
        reopenedBy: "rita",
        title: "ben",
      }),
    ).toEqual({
      createdBy: "ana",
      actor: "ana",
      setBy: "ana",
      approvedBy: "ana",
      reopenedBy: "ana",
      title: "ben",
    });
  });

  it("is the signed-in person where a person's own token writes @me, and what the payload says otherwise", () => {
    expect(
      named(ANAS_SESSION, { createdBy: "@me", actor: "planning-agent" }),
    ).toEqual({ createdBy: "ana", actor: "planning-agent" });
  });

  it("is left as written for a service token, which is refused 400 when it writes @me", () => {
    expect({
      written: named(A_SERVICE, { actor: "planning-agent" }),
      me: refusalOf(() => named(A_SERVICE, { actor: "@me" })),
    }).toEqual({ written: { actor: "planning-agent" }, me: 400 });
  });

  it("leaves a request without a payload alone", () => {
    expect(named(ANA_THROUGH_THE_GATEWAY, null)).toBeNull();
  });
});

function named(principal: Principal, payload: object | null) {
  const request = { payload } as unknown as Request;

  nameThePerson(request, principal);

  return request.payload;
}

function refusalOf(act: () => unknown): number | undefined {
  try {
    act();

    return undefined;
  } catch (err) {
    return (err as { output?: { statusCode?: number } }).output?.statusCode;
  }
}
