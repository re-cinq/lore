import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PULL } from "./git-view-cases.fixtures.js";
import { LoreClient } from "./lore-client.js";
import { startStubLore, type StubLore } from "./stub-lore.fixtures.js";

const TOKEN = "lore_tok_git";
const PULLS = "/api/repos/acme/payments/git/pulls";
const LOGIN = "/api/repos/acme/payments/git/login";
const OLDER = { ...PULL, number: 5, state: "closed" };

describe("LoreClient git pulls and login", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  const git = () =>
    new LoreClient({ url: stub.url, token: TOKEN }).project("acme/payments")
      .git;
  const lastRequest = () => {
    const { method, url, authorization } = stub.received.at(-1) ?? {};

    return { method, url, authorization };
  };

  it("answers the first open pull of feature/x, asking for the open pulls of that head", async () => {
    stub.answer({ status: 200, body: { pulls: [PULL, OLDER] } });

    const pull = await git().pulls.openForHead("feature/x");

    expect({ pull, request: lastRequest() }).toEqual({
      pull: PULL,
      request: {
        method: "GET",
        url: `${PULLS}?head=feature%2Fx&state=open`,
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });

  it("answers null when no pull of feature/x is open", async () => {
    stub.answer({ status: 200, body: { pulls: [] } });

    expect(await git().pulls.openForHead("feature/x")).toBeNull();
  });

  it("answers the first closed pull of feature/x, asking for the closed pulls of that head", async () => {
    stub.answer({ status: 200, body: { pulls: [OLDER, PULL] } });

    const pull = await git().pulls.lastClosedForHead("feature/x");

    expect({ pull, request: lastRequest() }).toEqual({
      pull: OLDER,
      request: {
        method: "GET",
        url: `${PULLS}?head=feature%2Fx&state=closed`,
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });

  it("answers null when no pull of feature/x is closed", async () => {
    stub.answer({ status: 200, body: { pulls: [] } });

    expect(await git().pulls.lastClosedForHead("feature/x")).toBeNull();
  });

  it("answers every closed pull of feature/x, asking for the closed pulls of that head", async () => {
    stub.answer({ status: 200, body: { pulls: [OLDER, PULL] } });

    const pulls = await git().pulls.forHead("feature/x", { state: "closed" });

    expect({ pulls, request: lastRequest() }).toEqual({
      pulls: [OLDER, PULL],
      request: {
        method: "GET",
        url: `${PULLS}?head=feature%2Fx&state=closed`,
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });

  it("answers every pull of feature/x, asking for no state when none is named", async () => {
    stub.answer({ status: 200, body: { pulls: [PULL] } });

    const pulls = await git().pulls.forHead("feature/x");

    expect({ pulls, url: lastRequest().url }).toEqual({
      pulls: [PULL],
      url: `${PULLS}?head=feature%2Fx`,
    });
  });

  it("answers the login the route names", async () => {
    stub.answer({ status: 200, body: { login: "lore[bot]" } });

    const login = await git().login();

    expect({ login, request: lastRequest() }).toEqual({
      login: "lore[bot]",
      request: {
        method: "GET",
        url: LOGIN,
        authorization: `Bearer ${TOKEN}`,
      },
    });
  });

  it("answers null when the route has no login", async () => {
    stub.answer({ status: 200, body: { login: null } });

    expect(await git().login()).toBeNull();
  });
});
