import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { BranchExistsError } from "@re-cinq/lore-shared/project/lib/github-port.js";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";

const port = vi.hoisted(() => ({
  createBranch: vi.fn(),
  defaultBranch: vi.fn(),
}));

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({ repo: port }),
}));

import { registerBearerScope } from "../../http/bearer-scope.js";
import { createBranchRoute } from "./station-write-routes.js";
import { zodFailAction } from "../../http/zod-validate.js";

async function post(
  payload: Record<string, unknown> = {
    branch: "lore/onboard/1",
    base: "develop",
  },
) {
  process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  const pool = makePool();

  setPool(pool as never);
  const server = Hapi.server();

  registerBearerScope(server, () => pool as never);
  server.route(createBranchRoute());
  const res = await server.inject({
    method: "POST",
    url: "/api/repos/acme/app/branches",
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    payload,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("createBranchRoute", () => {
  beforeEach(() => {
    port.createBranch.mockReset();
    port.defaultBranch.mockReset();
  });

  it("asks for keepExisting and answers ok when the branch already exists", async () => {
    port.createBranch.mockRejectedValue(
      new BranchExistsError("lore/onboard/1"),
    );

    const res = await post();

    expect(port.createBranch).toHaveBeenCalledWith(
      "lore/onboard/1",
      "develop",
      { keepExisting: true },
    );
    expect(res).toEqual({ status: 200, body: { ok: true } });
  });

  it("cuts the branch from the repository's default branch when base is omitted", async () => {
    port.defaultBranch.mockResolvedValue("trunk");
    port.createBranch.mockResolvedValue(undefined);

    const res = await post({ branch: "lore/onboard/1" });

    expect({
      res,
      calls: port.createBranch.mock.calls,
    }).toEqual({
      res: { status: 200, body: { ok: true } },
      calls: [["lore/onboard/1", "trunk", { keepExisting: true }]],
    });
  });

  describe("refusals", () => {
    const READER = "reader-token";
    const sha256 = (token: string) =>
      createHash("sha256").update(token).digest("hex");

    beforeEach(() => {
      port.createBranch.mockReset();
      port.createBranch.mockResolvedValue(undefined);
      port.defaultBranch.mockReset();
      port.defaultBranch.mockResolvedValue("main");
    });

    async function call(
      payload: unknown,
      authorization?: string,
    ): Promise<{ status: number }> {
      process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
      const pool = makePool();

      pool.query.mockImplementation(async (_sql: string, args?: unknown[]) => ({
        rows:
          Array.isArray(args) && args[0] === sha256(READER)
            ? [
                {
                  scopes: ["read"],
                  kind: "service",
                  name: "acme-stations",
                  login: null,
                  repos: [],
                },
              ]
            : [],
      }));
      setPool(pool as never);
      const server = Hapi.server({
        routes: { validate: { failAction: zodFailAction } },
      });

      registerBearerScope(server, () => pool as never);
      server.route(createBranchRoute());
      const res = await server.inject({
        method: "POST",
        url: "/api/repos/acme/app/branches",
        headers: authorization ? { authorization } : {},
        payload: payload as object,
      });

      return { status: res.statusCode };
    }

    const GOOD = { branch: "lore/onboard/1", base: "develop" };

    it("answers 401 and creates no branch without a credential", async () => {
      const res = await call(GOOD);

      expect({
        status: res.status,
        calls: port.createBranch.mock.calls,
      }).toEqual({ status: 401, calls: [] });
    });

    it("answers 401 and creates no branch for a made-up token", async () => {
      const res = await call(GOOD, "Bearer not-a-real-token");

      expect({
        status: res.status,
        calls: port.createBranch.mock.calls,
      }).toEqual({ status: 401, calls: [] });
    });

    it("answers 403 and creates no branch for a read-only token", async () => {
      const res = await call(GOOD, `Bearer ${READER}`);

      expect({
        status: res.status,
        calls: port.createBranch.mock.calls,
      }).toEqual({ status: 403, calls: [] });
    });

    it.each([
      ["a missing branch", { base: "develop" }],
      ["a branch that is not a string", { branch: 42, base: "develop" }],
      ["a base that is not a string", { branch: "lore/onboard/1", base: [] }],
    ])("answers 400 and creates no branch for %s", async (_label, payload) => {
      const res = await call(payload, `Bearer ${LEGACY_TOKEN}`);

      expect({
        status: res.status,
        calls: port.createBranch.mock.calls,
      }).toEqual({ status: 400, calls: [] });
    });

    it("does not answer ok when GitHub fails with an error other than BranchExistsError", async () => {
      port.createBranch.mockRejectedValue(
        Object.assign(new Error("Reference update failed"), { status: 422 }),
      );

      const res = await call(GOOD, `Bearer ${LEGACY_TOKEN}`);

      expect(res.status).toBe(500);
    });

    it("answers 500 and creates no branch when reading the default branch fails", async () => {
      port.defaultBranch.mockRejectedValue(
        Object.assign(new Error("Repository lookup failed"), { status: 502 }),
      );

      const res = await call(
        { branch: "lore/onboard/1" },
        `Bearer ${LEGACY_TOKEN}`,
      );

      expect({
        status: res.status,
        calls: port.createBranch.mock.calls,
      }).toEqual({ status: 500, calls: [] });
    });
  });
});
