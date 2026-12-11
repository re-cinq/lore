import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LoreClient } from "./lore-client.js";
import { startStubLore, type StubLore } from "./stub-lore.fixtures.js";
import { createTestLore, SeedSchema } from "./testing.js";

const SEED = SeedSchema.parse({
  repos: {
    "acme/api": {
      issues: [
        {
          number: 1,
          title: "Broken login",
          body: "Cannot sign in",
          labels: ["factory"],
          author: "alice",
        },
        {
          number: 2,
          title: "Slow search",
          body: "Takes 9 seconds",
          state: "closed",
          labels: ["factory", "perf"],
          author: "bob",
        },
        { number: 3, title: "Unowned", body: "No author" },
      ],
    },
    "acme/web": {
      issues: [
        {
          number: 7,
          title: "Dark mode",
          body: "Add it",
          labels: ["factory"],
          author: "alice",
        },
        { number: 8, title: "A pull", pullRequest: true, author: "alice" },
      ],
    },
  },
});

const lore = () => createTestLore(SEED, { scopes: ["read"] });
const api = () => lore().project("acme/api");

describe("project issues.list on the fake Lore", () => {
  it("lists only the issues opened by alice for creator alice", async () => {
    const { issues } = await api().issues.list({
      creator: "alice",
      state: "all",
    });

    expect(issues.map((issue) => issue.number)).toEqual([1]);
  });

  it("lists the open and the closed issue labelled factory for state all", async () => {
    const { issues } = await api().issues.list({
      labels: "factory",
      state: "all",
    });

    expect(issues.map((issue) => issue.number)).toEqual([1, 2]);
  });

  it("answers each row with its body and author for detail true", async () => {
    const { issues } = await api().issues.list({ detail: true, state: "all" });

    expect(issues[0]).toMatchObject({
      number: 1,
      body: "Cannot sign in",
      author: "alice",
    });
  });

  it("answers a null author for an issue seeded with none for detail true", async () => {
    const { issues } = await api().issues.list({ detail: true });

    expect(issues.find((issue) => issue.number === 3)?.author).toBeNull();
  });

  it("answers rows without body and author for a list without detail", async () => {
    const { issues } = await api().issues.list();

    expect(Object.keys(issues[0]).sort()).toEqual([
      "labels",
      "number",
      "repo",
      "state",
      "title",
    ]);
  });
});

describe("project issues.get on the fake Lore", () => {
  it("answers the labels, the author and the pull request flag false for detail true", async () => {
    expect(await api().issues.get(2, { detail: true })).toEqual({
      number: 2,
      title: "Slow search",
      state: "closed",
      url: null,
      body: "Takes 9 seconds",
      labels: ["factory", "perf"],
      author: "bob",
      pullRequest: false,
    });
  });

  it("answers the pull request flag true for a seeded pull request", async () => {
    const pull = await lore()
      .project("acme/web")
      .issues.get(8, { detail: true });

    expect(pull.pullRequest).toBe(true);
  });

  it("answers number, title, state, url and body alone without detail", async () => {
    expect(Object.keys(await api().issues.get(1)).sort()).toEqual([
      "body",
      "number",
      "state",
      "title",
      "url",
    ]);
  });
});

describe("issues.search on the fake Lore", () => {
  it("finds the factory issues of alice in every seeded repository", async () => {
    const { issues, failed } = await lore().issues.search({
      labels: ["factory"],
      creator: "alice",
    });

    expect({
      found: issues.map(({ repo, number }) => `${repo}#${number}`),
      failed,
    }).toEqual({ found: ["acme/api#1", "acme/web#7"], failed: [] });
  });

  it("includes the closed issue labelled perf for state all", async () => {
    const { issues } = await lore().issues.search({
      labels: ["perf"],
      state: "all",
    });

    expect(issues).toEqual([
      {
        repo: "acme/api",
        number: 2,
        title: "Slow search",
        state: "closed",
        labels: ["factory", "perf"],
        url: null,
        author: "bob",
        body: "Takes 9 seconds",
      },
    ]);
  });

  it("answers 400 when neither labels nor creator is given", async () => {
    await expect(lore().issues.search({ state: "all" })).rejects.toMatchObject({
      code: "bad_request",
      status: 400,
    });
  });
});

describe("the issue reads on the wire", () => {
  let stub: StubLore;

  beforeAll(async () => {
    stub = await startStubLore();
  });
  afterAll(() => stub.close());

  const wire = async (
    call: (client: LoreClient) => Promise<unknown>,
    body: object = { issues: [] },
  ) => {
    stub.answer({ status: 200, body });
    await call(new LoreClient({ url: stub.url, token: "t" }));

    return stub.received.at(-1)?.url;
  };

  it("sends no detail parameter for a list without detail", async () => {
    expect(
      await wire((client) =>
        client.project("acme/api").issues.list({ state: "open" }),
      ),
    ).toBe("/api/repos/acme/api/issues?state=open");
  });

  it("sends creator alice, state all and detail true for a detailed list", async () => {
    expect(
      await wire((client) =>
        client
          .project("acme/api")
          .issues.list({ creator: "alice", state: "all", detail: true }),
      ),
    ).toBe("/api/repos/acme/api/issues?creator=alice&state=all&detail=true");
  });

  it("sends the labels joined by a comma for an org search", async () => {
    expect(
      await wire(
        (client) =>
          client.issues.search({ labels: ["a", "b"], creator: "alice" }),
        { issues: [], failed: [] },
      ),
    ).toBe("/api/issues?labels=a%2Cb&creator=alice");
  });
});
