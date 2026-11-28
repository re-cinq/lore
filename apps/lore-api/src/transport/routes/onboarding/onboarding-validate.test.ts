import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Hapi from "@hapi/hapi";
import type { IngestStart, StoredValidation } from "@re-cinq/lore-shared";
import { registerBearerScope } from "../../http/bearer-scope.js";
import {
  onboardingValidateRoute,
  type OnboardingValidateDeps,
} from "./onboarding-validate.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const AT = "2026-11-28T10:00:00.000Z";

function recording(): OnboardingValidateDeps & {
  saved: [string, StoredValidation][];
} {
  const saved: [string, StoredValidation][] = [];

  return {
    saved,
    now: () => new Date("2026-11-28T10:01:00Z"),
    validate: (_repo: string, ingest: IngestStart) =>
      Promise.resolve({
        at: AT,
        webhook: {
          status: "passed",
          detail: "Lore's webhook is in place (hook 7)",
        },
        roundTrip: {
          status: "passed",
          detail: "GitHub delivered the ping to lore.example.com (HTTP 200)",
        },
        ingest,
      }),
    save: (repo, validation) => {
      saved.push([repo, validation]);

      return Promise.resolve();
    },
    lastIngestedAt: () => Promise.resolve(null),
  };
}

async function validate(deps: OnboardingValidateDeps, payload: object) {
  const s = Hapi.server();

  registerBearerScope(s, () => makePool() as never);
  s.route(onboardingValidateRoute(() => deps));
  const res = await s.inject({
    method: "POST",
    url: "/api/repos/acme/app/onboarding/validate",
    headers: AUTH,
    payload,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("POST /api/repos/{owner}/{repo}/onboarding/validate", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("stores acme/app's validation and answers its ingestion as waiting for lore-ingest.yml", async () => {
    const deps = recording();
    const answer = await validate(deps, {
      ingest: { started: ["lore-ingest.yml"], gaps: [] },
    });

    expect({ answer, saved: deps.saved.map(([repo]) => repo) }).toEqual({
      answer: {
        status: 200,
        body: {
          at: AT,
          webhook: {
            status: "passed",
            detail: "Lore's webhook is in place (hook 7)",
          },
          roundTrip: {
            status: "passed",
            detail: "GitHub delivered the ping to lore.example.com (HTTP 200)",
          },
          ingestion: {
            status: "waiting",
            detail: "Waiting for lore-ingest.yml to store their first records",
          },
        },
      },
      saved: ["acme/app"],
    });
  });
});
