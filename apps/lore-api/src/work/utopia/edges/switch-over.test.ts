import { describe, it, expect } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { EdgeStates } from "@re-cinq/lore-shared/utopia/edge-phases.js";
import {
  NO_PROGRESS,
  type SwitchProgress,
  type UnboundPhrase,
} from "../../../outbound/utopia/edge-switch-ledger.js";
import { advanceSwitchOver } from "./switch-over.js";
import {
  BaseBusy,
  type Bound,
  type Refused,
  type SwitchOverDeps,
} from "./switch-port.js";

const COVERS_A: UnboundPhrase = {
  id: "b-1",
  phrase: "covers",
  direction: "forward",
  marks: null,
};
const COVERS_B: UnboundPhrase = {
  id: "b-2",
  phrase: "covers",
  direction: "reverse",
  marks: "none",
};

const STARTED: SwitchProgress = { ...NO_PROGRESS, changedAt: "change-0" };

function world(states: EdgeStates = {}) {
  const held = {
    states,
    progress: Object.keys(states).length > 0 ? STARTED : NO_PROGRESS,
    changes: 0,
    reportRunning: false,
    behind: { count: 0, sample: [] as string[] },
    openSets: 0,
    docFailures: [] as string[],
    cleanUpFailures: [] as string[],
    setOwners: 0,
    pending: 0,
    facts: {} as Record<string, number>,
    bound: {} as Record<string, UnboundPhrase[]>,
    bindAnswer: "bound" as Bound,
    quiets: 0,
    calls: [] as string[],
    refusal: null as Refused | null,
    landedAsked: [] as boolean[],
    forgets: 0,
    forgotBeforeCount: [] as number[],
  };
  const deps: SwitchOverDeps = {
    read: async () => ({ states: held.states, progress: held.progress }),
    change: async ({ states: next, progress, setsLanded }) => {
      held.landedAsked.push(setsLanded);

      if (held.refusal) {
        return held.refusal;
      }
      held.changes += 1;
      held.states = next;
      held.progress = { ...progress, changedAt: `change-${held.changes}` };

      return null;
    },
    saveProgress: async (progress) => {
      held.progress = progress;
    },
    reportRunning: async () => held.reportRunning,
    markQuiet: async () => {
      held.quiets += 1;
      held.progress = { ...held.progress, quietAt: `quiet-${held.quiets}` };
    },
    pushDocs: async () => {
      held.calls.push("push docs");

      return held.docFailures;
    },
    forgetGoneTestFiles: async () => {
      held.forgets += 1;
    },
    testFilesBehind: async (since) => {
      held.calls.push(`test files behind ${since}`);
      held.forgotBeforeCount.push(held.forgets);

      return held.behind;
    },
    openSets: async () => held.openSets,
    cleanUpSets: async () => {
      held.calls.push("clean up sets");

      return { owners: held.setOwners, failed: held.cleanUpFailures };
    },
    base: {
      pending: async () => held.pending,
      facts: async (relation, origin) =>
        held.facts[`${relation}/${origin}`] ?? 0,
      bound: async (relation) => held.bound[relation] ?? [],
      unbind: async (phrase) => {
        held.calls.push(`unbind ${phrase.id}`);
        held.bound = Object.fromEntries(
          Object.entries(held.bound).map(([relation, phrases]) => [
            relation,
            phrases.filter(({ id }) => id !== phrase.id),
          ]),
        );
      },
      bind: async (relation, phrase) => {
        held.calls.push(
          `bind ${phrase.id} to ${relation} ${phrase.direction} ${phrase.marks}`,
        );

        if (held.bindAnswer !== "bound") {
          return held.bindAnswer;
        }
        held.bound[relation] = [...(held.bound[relation] ?? []), phrase];

        return "bound";
      },
    },
  };

  return { held, deps };
}

const BEHIND = { count: 3, sample: ["a.test.ts", "b.test.ts", "c.test.ts"] };
const REPORTED = { count: 0, sample: [] };

describe("the switch-over of a repository, forward", () => {
  it("sets covers to draining and then waits for the 3 test files no report wrote since the change", async () => {
    const { held, deps } = world();

    held.behind = BEHIND;
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toEqual({
      states: { covers: "draining" },
      target: { covers: "edges" },
      done: false,
      waiting:
        "3 test files not reported since quiet-1 (a.test.ts; b.test.ts; c.test.ts); the next full test report of the default branch writes them",
      steps: ["covers: statements → draining"],
    });
    expect(held.calls).toEqual(["test files behind quiet-1"]);
  });

  it("leaves covers at statements when Utopia refuses the queue read with 404, as one without the token routes does", async () => {
    const { held, deps } = world();

    deps.base.pending = () =>
      Promise.reject(new Error("utopia answered 404: not found"));

    await expect(advanceSwitchOver(deps, { covers: "edges" })).rejects.toThrow(
      "utopia answered 404",
    );
    expect([held.states, held.changes]).toEqual([{}, 0]);
  });

  it("keeps covers at draining while Utopia has 7 jobs for the base, then while 12 facts of covers still come from statements", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.pending = 7;
    held.facts["covers/statement"] = 12;
    const busy = await advanceSwitchOver(deps, { covers: "edges" });

    held.pending = 0;
    const undrained = await advanceSwitchOver(deps, { covers: "edges" });

    expect([busy.waiting, undrained.waiting]).toEqual([
      "Utopia has 7 jobs queued or running for the knowledge base",
      "12 facts of covers still come from statement items",
    ]);
    expect([busy.states, undrained.states, held.changes]).toEqual([
      { covers: "draining" },
      { covers: "draining" },
      0,
    ]);
  });

  it("waits, with the unbinding of b-1 it did kept, when Utopia does not answer the facts of covers in time", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.bound.covers = [COVERS_A];
    deps.base.facts = async () => {
      throw new BaseBusy("the facts of covers");
    };
    const late = await advanceSwitchOver(deps, { covers: "writing" });

    expect(late).toMatchObject({
      states: { covers: "draining" },
      done: false,
      waiting: "Utopia did not answer the facts of covers in time; call again",
      steps: ["unbound 1 phrases of covers"],
    });
    expect(held.calls).toEqual(["unbind b-1"]);
  });

  it("fails when the count of covers' facts fails with anything but a late answer", async () => {
    const { deps } = world({ covers: "draining" });

    deps.base.facts = async () => {
      throw new Error("utopia answered 500: boom");
    };

    await expect(
      advanceSwitchOver(deps, { covers: "writing" }),
    ).rejects.toThrow("utopia answered 500: boom");
  });

  it("unbinds b-1 while 108 facts of covers still come from statements, and sets writing only once the unbinding left none", async () => {
    const { held, deps } = world({ covers: "draining" });
    const unbind = deps.base.unbind;

    held.bound.covers = [COVERS_A];
    held.facts["covers/statement"] = 108;
    const counted = await advanceSwitchOver(deps, { covers: "writing" });

    deps.base.unbind = async (phrase) => {
      await unbind(phrase);
      held.facts["covers/statement"] = 0;
    };
    held.bound.covers = [COVERS_A];
    const retired = await advanceSwitchOver(deps, { covers: "writing" });

    expect(counted).toMatchObject({
      states: { covers: "draining" },
      steps: ["unbound 1 phrases of covers"],
      waiting: "108 facts of covers still come from statement items",
    });
    expect(retired.states).toEqual({ covers: "writing" });
  });

  it("unbinds the 2 phrases of covers once it is drained, waits for the recompute, then sets it to writing", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.bound.covers = [COVERS_A, COVERS_B];
    const unbound = await advanceSwitchOver(deps, { covers: "writing" });

    expect(unbound.steps).toEqual([
      "unbound 2 phrases of covers",
      "covers: draining → writing",
    ]);
    expect(held.calls).toEqual([
      "unbind b-1",
      "unbind b-2",
      "test files behind quiet-1",
    ]);
    expect([held.states, held.progress.unbound]).toEqual([
      { covers: "writing" },
      { covers: [COVERS_A, COVERS_B] },
    ]);
  });

  it("leaves covers at draining while the recompute an unbinding queued is running", async () => {
    const { held, deps } = world({ covers: "draining" });
    const unbind = deps.base.unbind;

    held.bound.covers = [COVERS_A];
    deps.base.unbind = async (phrase) => {
      await unbind(phrase);
      held.pending = 1;
    };
    const report = await advanceSwitchOver(deps, { covers: "writing" });

    expect(report.states).toEqual({ covers: "draining" });
    expect(report.waiting).toBe(
      "Utopia has 1 jobs queued or running for the knowledge base",
    );
  });

  it("records both phrases of covers before it unbinds the first, so a job that stops on the second still knows them", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.bound.covers = [COVERS_A, COVERS_B];
    deps.base.unbind = async (phrase) => {
      enforceTrue(phrase.id !== "b-2", Error, "utopia answered 503");
    };

    await expect(advanceSwitchOver(deps, { covers: "edges" })).rejects.toThrow(
      "utopia answered 503",
    );
    expect(held.progress.unbound).toEqual({ covers: [COVERS_A, COVERS_B] });
    expect(held.states).toEqual({ covers: "draining" });
  });

  it("sets covers to edges only once none of its 2 open edge sets is left", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.openSets = 2;
    const open = await advanceSwitchOver(deps, { covers: "edges" });

    held.openSets = 0;
    const landed = await advanceSwitchOver(deps, { covers: "edges" });

    expect(open).toMatchObject({
      states: { covers: "writing" },
      waiting:
        "2 edge sets have not landed; the next push of their files writes them again",
    });
    expect(landed).toMatchObject({
      states: { covers: "edges" },
      done: true,
      waiting: null,
      steps: ["covers: writing → edges"],
    });
  });

  it("unbinds b-1 again when it stands bound to covers at writing, and then waits for the 2 sets Utopia refused", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.bound.covers = [COVERS_A];
    held.openSets = 2;
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(held.calls).toEqual(["unbind b-1"]);
    expect(report).toMatchObject({
      states: { covers: "writing" },
      steps: ["unbound 1 phrases of covers"],
      waiting:
        "2 edge sets have not landed; the next push of their files writes them again",
    });
  });

  it("takes up covers at writing, set by hand with no change on record, and has every file written again before it sets edges", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.progress = NO_PROGRESS;
    held.behind = BEHIND;
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toMatchObject({
      states: { covers: "writing" },
      steps: [
        "took up states set without the job: every file is written again",
        "pushed the documents again",
      ],
    });
    expect(held.calls).toEqual(["push docs", "test files behind quiet-1"]);
    expect(report.waiting).toContain("3 test files not reported");
  });

  it("changes no state while a test report of the repository is still being mirrored", async () => {
    const { held, deps } = world();

    held.reportRunning = true;
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toMatchObject({
      states: {},
      steps: [],
      waiting:
        "a test report of the repository is still being mirrored; its states change between reports, and the files count from the report after it",
    });
    expect(held.changes).toBe(0);
  });

  it("counts the test files of covers only from the time no report part was owed after the change, not from the change", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = { ...STARTED, owed: { coverage: true, docs: false } };
    held.reportRunning = true;
    const running = await advanceSwitchOver(deps, { covers: "draining" });

    held.reportRunning = false;
    held.behind = BEHIND;
    const quiet = await advanceSwitchOver(deps, { covers: "draining" });

    expect([running.waiting, held.quiets]).toEqual([
      "a test report of the repository is still being mirrored; its states change between reports, and the files count from the report after it",
      1,
    ]);
    expect(held.calls).toEqual(["test files behind quiet-1"]);
    expect(quiet.waiting).toContain("3 test files not reported since quiet-1");
  });

  it("asks for no further test report once every test file of covers was reported, though a later write leaves 3 behind again", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = {
      ...STARTED,
      quietAt: "quiet-0",
      owed: { coverage: true, docs: false },
    };
    const reported = await advanceSwitchOver(deps, { covers: "draining" });

    held.behind = BEHIND;
    const later = await advanceSwitchOver(deps, { covers: "draining" });

    expect([reported.done, later.done, held.progress.owed]).toEqual([
      true,
      true,
      { coverage: false, docs: false },
    ]);
    expect(held.calls).toEqual(["test files behind quiet-0"]);
  });

  it("unbinds b-1, bound again to implemented_by at writing, before it pushes the documents Utopia would refuse", async () => {
    const { held, deps } = world({ implemented_by: "writing" });

    held.progress = { ...STARTED, owed: { coverage: false, docs: true } };
    held.bound.implemented_by = [COVERS_A];
    const report = await advanceSwitchOver(deps, { implemented_by: "writing" });

    expect(held.calls).toEqual(["unbind b-1", "push docs"]);
    expect(report).toMatchObject({
      done: true,
      steps: [
        "unbound 1 phrases of implemented_by",
        "pushed the documents again",
      ],
    });
  });

  it("pushes the documents itself after implemented_by is set to draining, once, and not again on the next call", async () => {
    const { held, deps } = world();
    const first = await advanceSwitchOver(deps, {
      implemented_by: "draining",
    });
    const second = await advanceSwitchOver(deps, {
      implemented_by: "draining",
    });

    expect(first).toMatchObject({
      done: true,
      steps: [
        "implemented_by: statements → draining",
        "pushed the documents again",
      ],
    });
    expect(second).toMatchObject({ done: true, steps: [] });
    expect(held.calls).toEqual(["push docs"]);
  });

  it("stays at draining, and pushes the documents again on the next call, when specs/a.md failed", async () => {
    const { held, deps } = world();

    held.docFailures = ["specs/a.md: utopia answered 503"];
    const failed = await advanceSwitchOver(deps, { implemented_by: "edges" });

    held.docFailures = [];
    held.bound.implemented_by = [];
    const pushed = await advanceSwitchOver(deps, { implemented_by: "edges" });

    expect(failed).toMatchObject({
      states: { implemented_by: "draining" },
      waiting: "documents not pushed again: specs/a.md: utopia answered 503",
    });
    expect(pushed.states).toEqual({ implemented_by: "edges" });
    expect(held.calls).toEqual(["push docs", "push docs", "push docs"]);
  });

  it("waits for a test report and pushes the documents when the two outcomes move, which both carry", async () => {
    const { held, deps } = world({ covers: "edges" });

    held.behind = BEHIND;
    const report = await advanceSwitchOver(deps, {
      covers: "edges",
      validated_by: "edges",
      violated_by: "edges",
    });

    expect(report.states).toEqual({
      covers: "edges",
      validated_by: "draining",
      violated_by: "draining",
    });
    expect(held.calls).toEqual(["push docs", "test files behind quiet-1"]);
  });

  it("keeps the outcomes at draining while 4 facts of violated_by still come from statements, though validated_by has none", async () => {
    const { held, deps } = world({
      covers: "edges",
      validated_by: "draining",
      violated_by: "draining",
    });

    held.facts["violated_by/statement"] = 4;
    const report = await advanceSwitchOver(deps, {
      covers: "edges",
      validated_by: "edges",
      violated_by: "edges",
    });

    expect(report.waiting).toBe(
      "4 facts of violated_by still come from statement items",
    );
  });
});

describe("a set of covers that Utopia refuses for good", () => {
  it("does not keep the outcomes from going back to statements: covers leaves writing first, and its 2 open sets go with it", async () => {
    const { held, deps } = world({
      covers: "writing",
      validated_by: "edges",
      violated_by: "edges",
    });

    deps.openSets = async () => (held.states.covers === "writing" ? 2 : 0);
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({ states: {}, done: true, waiting: null });
  });

  it("is not done at the target writing while 2 sets of covers have not landed, though every test file was reported", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.openSets = 2;
    const report = await advanceSwitchOver(deps, { covers: "writing" });

    expect(report).toMatchObject({
      states: { covers: "writing" },
      done: false,
      waiting:
        "2 edge sets have not landed; the next push of their files writes them again",
    });
  });
});

describe("a way back while a push under the edge states is still owed", () => {
  const ALL_BUT_DECIDED: EdgeStates = {
    covers: "edges",
    validated_by: "edges",
    violated_by: "edges",
  };

  it("takes implemented_by back from writing to draining though specs/a.md, which Utopia refuses as an edge set, was never pushed", async () => {
    const { held, deps } = world({
      ...ALL_BUT_DECIDED,
      implemented_by: "writing",
    });

    held.progress = { ...STARTED, owed: { coverage: false, docs: true } };
    held.docFailures = ["specs/a.md"];
    const report = await advanceSwitchOver(deps, ALL_BUT_DECIDED);

    expect(report).toMatchObject({
      states: { ...ALL_BUT_DECIDED, implemented_by: "draining" },
      waiting: "documents not pushed again: specs/a.md",
      steps: ["implemented_by: writing → draining"],
    });
  });

  it("still waits for the test report the outcomes owe at writing after implemented_by went back to draining before it", async () => {
    const { held, deps } = world({
      covers: "edges",
      validated_by: "writing",
      violated_by: "writing",
      implemented_by: "edges",
    });

    held.progress = { ...STARTED, owed: { coverage: true, docs: false } };
    held.behind = BEHIND;
    const report = await advanceSwitchOver(deps, ALL_BUT_DECIDED);

    expect([held.progress.owed, report.waiting]).toEqual([
      { coverage: true, docs: false },
      expect.stringContaining("3 test files not reported"),
    ]);
  });

  it("pushes the documents before implemented_by goes on from draining to statements, as that push is what takes its sets away", async () => {
    const { held, deps } = world({
      covers: "edges",
      implemented_by: "draining",
    });

    held.progress = { ...STARTED, owed: { coverage: false, docs: true } };
    held.docFailures = ["specs/a.md"];
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toMatchObject({
      states: { covers: "edges", implemented_by: "draining" },
      waiting: "documents not pushed again: specs/a.md",
      steps: [],
    });
  });
});

describe("a state change that looks again under the lock", () => {
  it("leaves covers at statements and waits when a test report began while Utopia was asked", async () => {
    const { held, deps } = world();

    held.refusal = "report";
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toEqual({
      states: {},
      target: { covers: "edges" },
      done: false,
      waiting:
        "a test report of the repository is still being mirrored; its states change between reports, and the files count from the report after it",
      steps: [],
    });
  });

  it("leaves covers at writing and waits when a file write left a set open after the open sets were counted", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.refusal = "sets";
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toMatchObject({
      states: { covers: "writing" },
      done: false,
      waiting:
        "a file write that ended as the states were to change left an edge set open; the next push of its file writes it again",
      steps: [],
    });
  });

  it("has the open sets counted again for covers from writing to edges and from draining back to statements, and not from statements to draining", async () => {
    const forward = world({ covers: "writing" });
    const back = world({ covers: "draining" });
    const first = world();

    first.held.behind = BEHIND;
    await advanceSwitchOver(forward.deps, { covers: "edges" });
    await advanceSwitchOver(back.deps, {});
    await advanceSwitchOver(first.deps, { covers: "draining" });

    expect([
      forward.held.landedAsked,
      back.held.landedAsked,
      first.held.landedAsked,
    ]).toEqual([[true], [true], [false]]);
  });

  it("leaves covers at writing, set by hand, untaken while a test report is being mirrored", async () => {
    const { held, deps } = world({ covers: "writing" });

    held.progress = NO_PROGRESS;
    held.refusal = "report";
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report).toMatchObject({
      done: false,
      waiting: expect.stringContaining("still being mirrored"),
      steps: [],
    });
    expect(held.progress).toEqual(NO_PROGRESS);
  });

  it("takes the test files the default branch no longer has off its list before it counts the files behind", async () => {
    const { held, deps } = world();

    held.behind = BEHIND;
    await advanceSwitchOver(deps, { covers: "edges" });

    expect(held.forgotBeforeCount).toEqual([1]);
  });
});

describe("a phrase decision whose answer does not show yet", () => {
  it("sends the unbinding of b-1 once a call and waits when Utopia still lists it as bound", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.bound.covers = [COVERS_A];
    deps.base.unbind = async (phrase) => {
      held.calls.push(`unbind ${phrase.id}`);
    };
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(held.calls).toEqual(["unbind b-1"]);
    expect(report).toMatchObject({
      states: { covers: "draining" },
      waiting:
        "Utopia still lists 1 phrases of covers as bound after this call decided them; ask again",
    });
  });

  it("sends the binding of b-1 and b-2 once a call and waits when Utopia still lists them as unbound", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = {
      ...STARTED,
      unbound: { covers: [COVERS_A, COVERS_B] },
    };
    deps.base.bind = async (_relation, phrase) => {
      held.calls.push(`bind ${phrase.id}`);

      return "bound";
    };
    const report = await advanceSwitchOver(deps, {});

    expect(held.calls).toEqual([
      "clean up sets",
      "bind b-1",
      "bind b-2",
      "clean up sets",
    ]);
    expect(report.waiting).toBe(
      "Utopia still lists 2 phrases of covers as unbound after this call decided them; ask again",
    );
  });
});

describe("the switch-over of a repository, back", () => {
  const unboundBefore: SwitchProgress = {
    ...STARTED,
    unbound: { covers: [COVERS_A, COVERS_B] },
  };

  it("takes covers from edges to draining and waits for the test report that rewrites its sets without it", async () => {
    const { held, deps } = world({ covers: "edges" });

    held.progress = unboundBefore;
    held.behind = BEHIND;
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({
      states: { covers: "draining" },
      steps: ["covers: edges → draining"],
    });
    expect(held.calls).toEqual(["test files behind quiet-1"]);
    expect(held.progress.unbound).toEqual({ covers: [COVERS_A, COVERS_B] });
  });

  it("deletes the ledger's sets, binds both phrases of covers as they were bound, waits for the recompute, then sets it to statements", async () => {
    const { held, deps } = world({ covers: "draining" });
    const bind = deps.base.bind;

    held.progress = unboundBefore;
    held.setOwners = 4;
    deps.base.bind = async (relation, phrase) => {
      held.setOwners = 0;
      held.pending = 5;

      return bind(relation, phrase);
    };
    const bound = await advanceSwitchOver(deps, {});

    held.pending = 0;
    const back = await advanceSwitchOver(deps, {});

    expect(bound).toMatchObject({
      states: { covers: "draining" },
      steps: [
        "deleted the edge sets the ledger held for 4 files",
        "bound 2 phrases of covers again",
      ],
      waiting: "Utopia has 5 jobs queued or running for the knowledge base",
    });
    expect(held.calls.slice(0, 4)).toEqual([
      "clean up sets",
      "bind b-1 to covers forward null",
      "bind b-2 to covers reverse none",
      "clean up sets",
    ]);
    expect([back.states, back.done, held.progress.unbound]).toEqual([
      {},
      true,
      {},
    ]);
  });

  it("binds only b-2 again when b-1 already stands bound to covers", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = unboundBefore;
    held.bound.covers = [COVERS_A];
    await advanceSwitchOver(deps, {});

    expect(held.calls.filter((call) => call.startsWith("bind"))).toEqual([
      "bind b-2 to covers reverse none",
    ]);
  });

  it("keeps covers at draining when Utopia refuses its phrase because an edge set still holds it", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = unboundBefore;
    held.bindAnswer = "held";
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({
      states: { covers: "draining" },
      waiting:
        "Utopia still holds covers in an edge set and binds no phrase to it; push the repository again",
    });
  });

  it("binds no phrase of covers while 9 of its facts are still held by edge sets, or while 1 set is open", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.progress = unboundBefore;
    held.facts["covers/edge_set"] = 9;
    const heldFacts = await advanceSwitchOver(deps, {});

    held.facts["covers/edge_set"] = 0;
    held.openSets = 1;
    const open = await advanceSwitchOver(deps, {});

    expect([heldFacts.waiting, open.waiting]).toEqual([
      "9 facts of covers still come from edge sets",
      "1 edge sets have not landed; the next push of their files writes them again",
    ]);
    expect(held.calls.filter((call) => call.startsWith("bind"))).toEqual([]);
  });

  it("sends the delete of an open set again through the cleanup before it counts the open sets of the last relation", async () => {
    const { held, deps } = world({ covers: "draining" });
    const cleanUp = deps.cleanUpSets;

    held.openSets = 1;
    held.setOwners = 1;
    deps.cleanUpSets = async () => {
      held.openSets = 0;

      return cleanUp();
    };
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({
      states: {},
      steps: [
        "deleted the edge sets the ledger held for 1 files",
        "covers: draining → statements",
      ],
    });
  });

  it("leaves b-1 as it stands when someone bound it to another relation since, drops it from the record, and binds b-2", async () => {
    const { held, deps } = world({ covers: "draining" });
    const bind = deps.base.bind;

    held.progress = unboundBefore;
    deps.base.bind = async (relation, phrase) =>
      phrase.id === "b-1" ? "taken" : bind(relation, phrase);
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({
      states: {},
      steps: [
        "bound 1 phrases of covers again",
        "left 1 phrases of covers as they stand: bound to another relation since",
        "covers: draining → statements",
      ],
    });
    expect(held.bound.covers).toEqual([COVERS_B]);
  });

  it("keeps covers at draining and names the set when test:a.test.ts>src/a.ts could not be deleted", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.cleanUpFailures = ["test:a.test.ts>src/a.ts: utopia answered 503"];
    const report = await advanceSwitchOver(deps, {});

    expect(report).toMatchObject({
      states: { covers: "draining" },
      waiting:
        "edge sets not deleted: test:a.test.ts>src/a.ts: utopia answered 503",
    });
  });

  it("deletes no set when implemented_by goes back while covers is still at edges", async () => {
    const { held, deps } = world({
      covers: "edges",
      implemented_by: "draining",
    });
    const report = await advanceSwitchOver(deps, { covers: "edges" });

    expect(report.states).toEqual({ covers: "edges" });
    expect(held.calls).toEqual(["push docs"]);
  });

  it("is done at statements only after the test report that puts covers back into the items", async () => {
    const { held, deps } = world({ covers: "draining" });

    held.behind = BEHIND;
    const waiting = await advanceSwitchOver(deps, {});

    held.behind = REPORTED;
    const done = await advanceSwitchOver(deps, {});

    expect([waiting.states, waiting.done, done.done]).toEqual([
      {},
      false,
      true,
    ]);
    expect(waiting.steps.at(-1)).toBe("covers: draining → statements");
  });
});
