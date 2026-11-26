import { describe, it, expect } from "vitest";
import {
  UtopiaError,
  type KnowledgeBaseMember,
  type UtopiaSession,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { restrictBases } from "./restrict-bases.js";

const LORE = { user_id: "u-lore", email: "lore@example.test", role: "admin" };

const OTHER = { user_id: "u-ada", email: "ada@example.test", role: "admin" };

const base = (name: string) => ({ name, kb_id: `kb-${name}` });

const timeoutError = () =>
  new DOMException("The operation was aborted due to timeout", "TimeoutError");

type Answer = () => unknown;

interface FakeUtopia {
  members?: Record<string, Answer>;
  patches?: Record<string, Answer>;
  opens?: Record<string, Answer>;
  outsideLoreView?: string[];
  leavesLoreViewOnRestrict?: string[];
  restrictedAtStart?: string[];
  appliedDespiteError?: string[];
  loreListing?: (listed: unknown) => unknown;
}

const settle = async (answer: Answer | undefined, fallback: unknown) =>
  answer ? answer() : fallback;

interface FakeState {
  fake: FakeUtopia;
  calls: string[];
  outOfView: Set<string>;
  restricted: Set<string>;
}

const appliesPatch = (fake: FakeUtopia, kbId: string) =>
  !fake.patches?.[kbId] || Boolean(fake.appliedDespiteError?.includes(kbId));

const patchLands = (
  { fake, outOfView, restricted }: Omit<FakeState, "calls">,
  kbId: string,
) => {
  if (fake.leavesLoreViewOnRestrict?.includes(kbId)) {
    outOfView.add(kbId);
  }

  if (appliesPatch(fake, kbId)) {
    restricted.add(kbId);
  }
};

const sessionCalls = ({ fake, calls, outOfView, restricted }: FakeState) => ({
  listKnowledgeBaseMembers: async (kbId: string) => {
    calls.push(`members ${kbId}`);

    return settle(fake.members?.[kbId], [LORE]);
  },
  restrictKnowledgeBase: async (kbId: string) => {
    calls.push(`patch ${kbId}`);
    patchLands({ fake, outOfView, restricted }, kbId);

    return settle(fake.patches?.[kbId], { id: kbId, name: kbId });
  },
  openKnowledgeBase: async (kbId: string) => {
    calls.push(`open ${kbId}`);
    restricted.delete(kbId);

    return settle(fake.opens?.[kbId], { id: kbId, name: kbId });
  },
});

const loreCalls = (state: FakeState, kbIds: string[]) => ({
  listKnowledgeBases: async (workspaceId: string) => {
    state.calls.push(`lore lists ${workspaceId}`);
    const listed = kbIds
      .filter((id) => !state.outOfView.has(id))
      .map((id) => ({
        id,
        name: id,
        visibility: state.restricted.has(id) ? "restricted" : "open",
      }));

    return state.fake.loreListing ? state.fake.loreListing(listed) : listed;
  },
});

const failingAfter = (calls: number) => {
  let made = 0;

  return (listed: unknown) => {
    made += 1;

    if (made > calls) {
      throw new UtopiaError(503, "{}");
    }

    return listed;
  };
};

const run = async (
  fake: FakeUtopia,
  names: string[],
  loreEmail = "lore@example.test",
) => {
  const state = {
    fake,
    calls: [],
    outOfView: new Set(fake.outsideLoreView),
    restricted: new Set(fake.restrictedAtStart),
  };
  const lines: string[] = [];
  const stored = names.map(base);
  const by = {
    session: sessionCalls(state) as unknown as UtopiaSession,
    lore: loreCalls(
      state,
      stored.map((row) => row.kb_id),
    ) as unknown as UtopiaSession,
    workspaceId: "ws-lore",
    loreEmail,
  };
  const results = await restrictBases(by, stored, (line) => lines.push(line));

  return { calls: state.calls as string[], results, lines };
};

const patchesAndOpens = (calls: string[]) =>
  calls.filter((call) => /^(patch|open) /.test(call));

const outcomes = (results: { kb_id: string; outcome: string }[]) =>
  results.map((result) => `${result.kb_id} ${result.outcome}`);

const STILL_OPEN =
  "; Lore's Utopia token still lists the base open, so the change may still land: run the route again in a minute";

const throwing = (error: unknown) => () => {
  throw error;
};

describe("restrictBases", () => {
  it("reads each base as Lore's token lists it, checks its members, patches it restricted, then checks Lore's token still lists it, base after base", async () => {
    const { calls, results } = await run({}, ["floor", "lore"]);

    expect({ calls, outcomes: outcomes(results) }).toEqual({
      calls: [
        "lore lists ws-lore",
        "members kb-floor",
        "patch kb-floor",
        "lore lists ws-lore",
        "lore lists ws-lore",
        "members kb-lore",
        "patch kb-lore",
        "lore lists ws-lore",
      ],
      outcomes: ["kb-floor restricted", "kb-lore restricted"],
    });
  });

  it("answers lore_not_member and patches nothing for a base whose member list lacks the Lore person", async () => {
    const members = { "kb-floor": (): KnowledgeBaseMember[] => [OTHER] };
    const { calls, results } = await run({ members }, ["floor"]);

    expect({ calls, outcomes: outcomes(results) }).toEqual({
      calls: ["lore lists ws-lore", "members kb-floor"],
      outcomes: ["kb-floor lore_not_member"],
    });
  });

  it("matches the Lore person's email without regard to case or surrounding spaces", async () => {
    const { results } = await run({}, ["floor"], "  Lore@Example.TEST ");

    expect(outcomes(results)).toEqual(["kb-floor restricted"]);
  });

  it("answers stays_open with 422: default_kb_open when Utopia keeps the workspace's default base open", async () => {
    const patches = {
      "kb-memory": throwing(
        new UtopiaError(422, '{"code":"default_kb_open","error":"stays open"}'),
      ),
    };
    const { results } = await run({ patches }, ["memory"]);

    expect(results).toEqual([
      {
        ...base("memory"),
        outcome: "stays_open",
        message: "422: default_kb_open",
      },
    ]);
  });

  it("answers refused with Utopia's status alone when the session is not admin of the base", async () => {
    const members = {
      "kb-floor": throwing(new UtopiaError(403, '{"error":"no permission"}')),
    };
    const { calls, results } = await run({ members }, ["floor"]);

    expect({ calls, results }).toEqual({
      calls: ["lore lists ws-lore", "members kb-floor"],
      results: [{ ...base("floor"), outcome: "refused", message: "403" }],
    });
  });

  it("answers timeout for a base Utopia does not answer in time and goes on to restrict the next", async () => {
    const patches = { "kb-floor": throwing(timeoutError()) };
    const { calls, results } = await run({ patches }, ["floor", "lore"]);

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "patch kb-lore"],
      results: [
        {
          ...base("floor"),
          outcome: "timeout",
          message: `no answer from Utopia in time${STILL_OPEN}`,
          pending: true,
        },
        { ...base("lore"), outcome: "restricted" },
      ],
    });
  });

  it("answers refused with no answer from Utopia when the request reaches no Utopia, and goes on", async () => {
    const members = { "kb-floor": throwing(new TypeError("fetch failed")) };
    const { results } = await run({ members }, ["floor", "lore"]);

    expect(results).toEqual([
      {
        ...base("floor"),
        outcome: "refused",
        message: "no answer from Utopia",
      },
      { ...base("lore"), outcome: "restricted" },
    ]);
  });

  it("opens a base again and answers lore_not_member reverted when Lore's token no longer lists it once restricted, as with the operator's own email", async () => {
    const operatorOnly = (): KnowledgeBaseMember[] => [OTHER];
    const { calls, results } = await run(
      {
        leavesLoreViewOnRestrict: ["kb-floor"],
        members: { "kb-floor": operatorOnly, "kb-lore": operatorOnly },
      },
      ["floor", "lore"],
      "ada@example.test",
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "open kb-floor", "patch kb-lore"],
      results: [
        { ...base("floor"), outcome: "lore_not_member", reverted: true },
        { ...base("lore"), outcome: "restricted" },
      ],
    });
  });

  it("answers lore_lost_access and logs one utopia line when opening the hidden base again fails", async () => {
    const opens = { "kb-floor": throwing(new UtopiaError(403, "{}")) };
    const { results, lines } = await run(
      { leavesLoreViewOnRestrict: ["kb-floor"], opens },
      ["floor"],
    );

    expect({ results, lines }).toEqual({
      results: [
        {
          ...base("floor"),
          outcome: "lore_lost_access",
          message: expect.stringMatching(/opening it again failed \(403\)/),
        },
      ],
      lines: [
        expect.stringMatching(
          /^\[utopia\] floor \(kb-floor\) restricted, but Lore's Utopia token no longer reads it/,
        ),
      ],
    });
  });

  it("opens the base again and answers refused reverted when Lore's token cannot list the bases after the PATCH", async () => {
    let listings = 0;
    const loreListing = () => {
      listings += 1;

      if (listings > 1) {
        throw new UtopiaError(401, "{}");
      }

      return [{ id: "kb-floor", name: "floor" }];
    };
    const { calls, results } = await run({ loreListing }, ["floor"]);

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "open kb-floor"],
      results: [
        {
          ...base("floor"),
          outcome: "refused",
          message:
            "Lore's Utopia token could not confirm it still reads the base: 401",
          reverted: true,
        },
      ],
    });
  });

  it("checks a timed-out PATCH as well, and opens the base again when Lore's token no longer lists it", async () => {
    const { calls, results } = await run(
      {
        leavesLoreViewOnRestrict: ["kb-floor"],
        patches: { "kb-floor": throwing(timeoutError()) },
      },
      ["floor"],
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "open kb-floor"],
      results: [
        { ...base("floor"), outcome: "lore_not_member", reverted: true },
      ],
    });
  });

  it("answers refused and patches nothing for a base Lore's token does not list before the change", async () => {
    const { calls, results } = await run({ outsideLoreView: ["kb-floor"] }, [
      "floor",
    ]);

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: [],
      results: [
        {
          ...base("floor"),
          outcome: "refused",
          message: expect.stringMatching(/^not listed for Lore's Utopia token/),
        },
      ],
    });
  });

  it("answers restricted unchanged and patches nothing for a base Lore's token already lists restricted", async () => {
    const { calls, results } = await run({ restrictedAtStart: ["kb-floor"] }, [
      "floor",
    ]);

    expect({ calls, results }).toEqual({
      calls: ["lore lists ws-lore"],
      results: [{ ...base("floor"), outcome: "restricted", unchanged: true }],
    });
  });

  it("keeps an already restricted base restricted on a rerun whose confirmation fails, and opens again only the base this run restricted", async () => {
    const { calls, results } = await run(
      { restrictedAtStart: ["kb-floor"], loreListing: failingAfter(2) },
      ["floor", "lore"],
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-lore", "open kb-lore"],
      results: [
        { ...base("floor"), outcome: "restricted", unchanged: true },
        {
          ...base("lore"),
          outcome: "refused",
          message:
            "Lore's Utopia token could not confirm it still reads the base: 503",
          reverted: true,
        },
      ],
    });
  });

  it("checks a PATCH whose connection drops after Utopia stored it, and opens the base again when Lore's token no longer lists it", async () => {
    const { calls, results } = await run(
      {
        leavesLoreViewOnRestrict: ["kb-floor"],
        patches: { "kb-floor": throwing(new TypeError("terminated")) },
      },
      ["floor"],
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "open kb-floor"],
      results: [
        { ...base("floor"), outcome: "lore_not_member", reverted: true },
      ],
    });
  });

  it("answers no_answer pending for a PATCH whose answer cannot be read when Lore's token still lists the base open, and opens nothing", async () => {
    const { calls, results } = await run(
      { patches: { "kb-floor": throwing(new SyntaxError("Unexpected end")) } },
      ["floor"],
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor"],
      results: [
        {
          ...base("floor"),
          outcome: "no_answer",
          message: `no answer from Utopia${STILL_OPEN}`,
          pending: true,
        },
      ],
    });
  });

  it("checks a PATCH answered 503 after Utopia applied it, and opens the base again when Lore's token no longer lists it", async () => {
    const { calls, results } = await run(
      {
        leavesLoreViewOnRestrict: ["kb-floor"],
        appliedDespiteError: ["kb-floor"],
        patches: { "kb-floor": throwing(new UtopiaError(503, "{}")) },
      },
      ["floor"],
    );

    expect({ calls: patchesAndOpens(calls), results }).toEqual({
      calls: ["patch kb-floor", "open kb-floor"],
      results: [
        { ...base("floor"), outcome: "lore_not_member", reverted: true },
      ],
    });
  });

  it("answers no_answer pending for a PATCH answered 502, 408 or 429 while Lore's token still lists the base open", async () => {
    const answered = await Promise.all(
      [502, 408, 429].map((status) =>
        run(
          { patches: { "kb-floor": throwing(new UtopiaError(status, "{}")) } },
          ["floor"],
        ),
      ),
    );

    expect(
      answered.map(({ results }) => [results[0].outcome, results[0].pending]),
    ).toEqual([
      ["no_answer", true],
      ["no_answer", true],
      ["no_answer", true],
    ]);
  });

  it("answers restricted once Lore's token lists the base restricted after a PATCH that timed out", async () => {
    const { results } = await run(
      {
        appliedDespiteError: ["kb-floor"],
        patches: { "kb-floor": throwing(timeoutError()) },
      },
      ["floor"],
    );

    expect(results).toEqual([{ ...base("floor"), outcome: "restricted" }]);
  });
});
