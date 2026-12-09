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
    githubName: (stored, named) =>
      Promise.resolve({ stored, github: named ?? stored, found: true }),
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

  it("validates on acme/renamed-app, the name the stations say GitHub gives the repository now, with the row of acme/app, and saves to that row", async () => {
    const deps = recording();
    const used: string[] = [];
    const ingest = { started: ["lore-ingest.yml"], gaps: [] };

    const res = await validate(
      {
        ...deps,
        githubName: (stored, named) => {
          used.push(`confirmed ${named} for the row ${stored}`);

          return Promise.resolve({
            stored,
            github: named ?? stored,
            found: true,
          });
        },
        validate: (repo, started, storedAs) => {
          used.push(`validated on ${repo} with the row ${storedAs}`);

          return deps.validate(repo, started, storedAs);
        },
      },
      { ingest, github_repo: "acme/renamed-app" },
    );

    expect({
      status: res.status,
      used,
      savedTo: deps.saved.map(([repo]) => repo),
    }).toEqual({
      status: 200,
      used: [
        "confirmed acme/renamed-app for the row acme/app",
        "validated on acme/renamed-app with the row acme/app",
      ],
      savedTo: ["acme/app"],
    });
  });

  it("validates and saves nothing when the name the stations sent is not the repository the row of acme/app holds", async () => {
    const deps = recording();
    let validated = 0;

    const res = await validate(
      {
        ...deps,
        githubName: () =>
          Promise.reject(
            Object.assign(new Error("acme/other is GitHub repository 910"), {
              statusCode: 409,
            }),
          ),
        validate: (repo, started, storedAs) => {
          validated += 1;

          return deps.validate(repo, started, storedAs);
        },
      },
      {
        ingest: { started: [], gaps: [] },
        github_repo: "acme/other",
      },
    );

    expect({ ok: res.status === 200, validated, saved: deps.saved }).toEqual({
      ok: false,
      validated: 0,
      saved: [],
    });
  });

  it("validates with, saves to and reads the last ingest of acme/stored-app, the name the row holds, when the path names it in another letter case", async () => {
    const deps = recording();
    const used: string[] = [];
    const res = await validate(
      {
        ...deps,
        githubName: () =>
          Promise.resolve({
            stored: "acme/stored-app",
            github: "acme/stored-app",
            found: true,
          }),
        validate: (repo, started, storedAs) => {
          used.push(`validated on ${repo} with the row ${storedAs}`);

          return deps.validate(repo, started, storedAs);
        },
        lastIngestedAt: (repo) => {
          used.push(`last ingest of ${repo}`);

          return Promise.resolve(null);
        },
      },
      { ingest: { started: [], gaps: [] } },
    );

    expect({
      status: res.status,
      used,
      savedTo: deps.saved.map(([repo]) => repo),
    }).toEqual({
      status: 200,
      used: [
        "validated on acme/stored-app with the row acme/stored-app",
        "last ingest of acme/stored-app",
      ],
      savedTo: ["acme/stored-app"],
    });
  });

  it("answers 404, validating and saving nothing, when no row holds the repository's name", async () => {
    const deps = recording();
    let validated = 0;
    const res = await validate(
      {
        ...deps,
        githubName: (stored) =>
          Promise.resolve({ stored, github: stored, found: false }),
        validate: (repo, started, storedAs) => {
          validated += 1;

          return deps.validate(repo, started, storedAs);
        },
      },
      { ingest: { started: [], gaps: [] } },
    );

    expect({ res, validated, saved: deps.saved }).toEqual({
      res: {
        status: 404,
        body: expect.objectContaining({
          error:
            "acme/app has no repository row, so there is nothing to validate and nowhere to keep the result",
        }),
      },
      validated: 0,
      saved: [],
    });
  });
});
