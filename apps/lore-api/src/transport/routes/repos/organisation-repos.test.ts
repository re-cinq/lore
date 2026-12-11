import { describe, it, expect } from "vitest";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  servedPersonServer,
  useServedPersonEnv,
} from "../../http/served-person.fixtures.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoDeclarationOf } from "../../http/repo-declaration.js";
import {
  organisationReposRoute,
  type OrganisationRepo,
} from "./organisation-repos.js";

const PATH = "/api/github/repositories";

const APP: OrganisationRepo = {
  fullName: "acme/app",
  owner: "acme",
  name: "app",
  visibility: "private",
  onboarded: true,
};
const DOCS: OrganisationRepo = {
  fullName: "acme/docs",
  owner: "acme",
  name: "docs",
  visibility: null,
  onboarded: false,
};
const API: OrganisationRepo = {
  fullName: "acme/api",
  owner: "acme",
  name: "api",
  visibility: "public",
  onboarded: false,
};

describe("organisation repositories route", () => {
  useServedPersonEnv();

  it("answers every repository sorted by full name to a service token", async () => {
    const served = servedPersonServer([
      organisationReposRoute(async () => [DOCS, APP, API]),
    ]);
    const res = await served.get("service", PATH);

    expect(res).toEqual({
      status: 200,
      body: { repositories: [APP, API, DOCS].sort(byFullName) },
    });
  });

  it("answers only acme/app, the repository ada may read, to the person ada", async () => {
    const served = servedPersonServer([
      organisationReposRoute(async () => [DOCS, APP, API]),
    ]);
    const res = await served.get("person", PATH);

    expect(res).toEqual({ status: 200, body: { repositories: [APP] } });
  });

  it("leaves the archived repository out and keeps the answer shape when archived=false is asked", async () => {
    const served = servedPersonServer([
      organisationReposRoute(async () => [
        { ...API, archived: true },
        APP,
        DOCS,
      ]),
    ]);
    const res = await served.get("service", `${PATH}?archived=false`);

    expect(res).toEqual({
      status: 200,
      body: { repositories: [APP, DOCS].sort(byFullName) },
    });
  });

  it("answers the archived repository, without an archived key, when archived is not asked", async () => {
    const served = servedPersonServer([
      organisationReposRoute(async () => [{ ...API, archived: true }, APP]),
    ]);
    const res = await served.get("service", PATH);

    expect(res).toEqual({
      status: 200,
      body: { repositories: [APP, API].sort(byFullName) },
    });
  });

  it("declares the route at the read level over the repositories it spans", () => {
    const server = Hapi.server();

    registerBearerScope(server, () => makePool() as never);
    server.route(organisationReposRoute(async () => []));
    const [route] = server.table();

    expect({
      route: `${route.method.toUpperCase()} ${route.path}`,
      declaration: repoDeclarationOf({ route }),
    }).toEqual({
      route: `GET ${PATH}`,
      declaration: { level: "read", source: { from: "spans" } },
    });
  });
});

function byFullName(a: OrganisationRepo, b: OrganisationRepo) {
  return a.fullName.localeCompare(b.fullName);
}
