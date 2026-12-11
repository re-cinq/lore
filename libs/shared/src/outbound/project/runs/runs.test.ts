import { describe, it, expect } from "vitest";
import { FloorRuns } from "./runs.js";
import { InMemoryFloorRuns } from "./runs-memory.js";

const SCHEDULED = {
  started_by: { kind: "value", ref: "schedule", by: "lore" },
} as const;

describe("FloorRuns", () => {
  it("starts code-review on re-cinq/Lore with repo github.com/re-cinq/lore", async () => {
    const floor = new InMemoryFloorRuns();
    const runs = new FloorRuns("re-cinq/Lore", floor);

    const started = await runs.start("code-review", {
      startItems: {
        started_by: { kind: "value", ref: "schedule", by: "lore" },
      },
    });

    expect(started).toMatchObject({
      run: { lineId: "code-review", repo: "github.com/re-cinq/lore" },
      joined: false,
    });
  });

  it("starts code-review for acme/widgets on its own version own-hash and for acme/gadgets on the floor-wide line-hash", async () => {
    const floor = new InMemoryFloorRuns();

    floor.holdRepoVersion("code-review", "github.com/acme/widgets", "own-hash");
    const [widgets, gadgets] = await Promise.all(
      ["acme/widgets", "acme/gadgets"].map((repo) =>
        new FloorRuns(repo, floor).start("code-review", {
          startItems: SCHEDULED,
        }),
      ),
    );

    expect([widgets.run, gadgets.run]).toMatchObject([
      { repo: "github.com/acme/widgets", lineHash: "own-hash" },
      { repo: "github.com/acme/gadgets", lineHash: "line-hash" },
    ]);
  });

  it("pages only re-cinq/lore's runs when re-cinq/other has one too", async () => {
    const floor = new InMemoryFloorRuns();
    const startItems = {
      started_by: { kind: "value", ref: "schedule", by: "lore" },
    } as const;

    await new FloorRuns("re-cinq/lore", floor).start("code-review", {
      startItems,
    });
    await new FloorRuns("re-cinq/other", floor).start("spec-upkeep", {
      startItems,
    });

    const page = await new FloorRuns("re-cinq/lore", floor).page();

    expect(page).toMatchObject({
      items: [{ lineId: "code-review", repo: "github.com/re-cinq/lore" }],
      nextCursor: null,
    });
  });

  it("reads re-cinq/lore's own run run-1 through re-cinq/lore", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const { run } = await lore.start("code-review", { startItems: SCHEDULED });

    expect(await lore.get(run.id)).toMatchObject({
      run: { id: "run-1", repo: "github.com/re-cinq/lore" },
    });
  });

  it("answers null for re-cinq/other's run read through re-cinq/lore", async () => {
    const floor = new InMemoryFloorRuns();
    const { run } = await new FloorRuns("re-cinq/other", floor).start(
      "code-review",
      { startItems: SCHEDULED },
    );

    expect(await new FloorRuns("re-cinq/lore", floor).get(run.id)).toBeNull();
  });

  it("cancels re-cinq/lore's own run with reason superseded", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const { run } = await lore.start("code-review", { startItems: SCHEDULED });

    expect(await lore.cancel(run.id, "superseded")).toMatchObject({
      id: "run-1",
      outcome: "cancelled",
      reason: "superseded",
    });
  });

  it("refuses to cancel re-cinq/other's run from re-cinq/lore and leaves it open", async () => {
    const floor = new InMemoryFloorRuns();
    const { run } = await new FloorRuns("re-cinq/other", floor).start(
      "code-review",
      { startItems: SCHEDULED },
    );

    await expect(
      new FloorRuns("re-cinq/lore", floor).cancel(run.id, "superseded"),
    ).rejects.toThrow(new Error("re-cinq/lore has no run run-1 to cancel"));
    expect(await floor.runs.get(run.id)).toMatchObject({
      run: { outcome: null },
    });
  });

  it("pages re-cinq/lore's open code-review runs only, leaving its finished one and its spec-upkeep run out", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const finished = await lore.start("code-review", { startItems: SCHEDULED });

    await lore.cancel(finished.run.id, "superseded");
    await lore.start("code-review", { startItems: SCHEDULED });
    await lore.start("spec-upkeep", { startItems: SCHEDULED });

    expect(await lore.page({ line: "code-review", open: true })).toMatchObject({
      items: [{ id: "run-2", lineId: "code-review" }],
    });
  });

  it("reads every finished implementation-loop run of re-cinq/lore, run-1 and run-3, past re-cinq/other's", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const other = new FloorRuns("re-cinq/other", floor);

    for (const runs of [lore, other, lore]) {
      const { run } = await runs.start("implementation-loop", {
        startItems: SCHEDULED,
      });

      await runs.cancel(run.id, "done");
    }

    expect(
      (await lore.every({ line: "implementation-loop", open: false })).map(
        (run) => run.id,
      ),
    ).toEqual(["run-3", "run-1"]);
  });

  it("finds re-cinq/lore's code-review run for pull request 7, not re-cinq/other's", async () => {
    const floor = new InMemoryFloorRuns();
    const pull7 = {
      ...SCHEDULED,
      pr_number: { kind: "value", ref: "7", by: "lore" },
    } as const;

    await new FloorRuns("re-cinq/other", floor).start("code-review", {
      startItems: pull7,
    });
    await new FloorRuns("re-cinq/lore", floor).start("code-review", {
      startItems: pull7,
    });

    expect(
      await new FloorRuns("re-cinq/lore", floor).find(
        { line: "code-review" },
        (run) => run.startItems.pr_number?.ref === "7",
      ),
    ).toMatchObject({ id: "run-2", repo: "github.com/re-cinq/lore" });
  });

  it("walks re-cinq/lore's runs a page at a time and stops at the first page take accepts", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);

    await lore.start("code-review", { startItems: SCHEDULED });
    await new FloorRuns("re-cinq/other", floor).start("code-review", {
      startItems: SCHEDULED,
    });
    const seen: string[][] = [];

    expect(
      await lore.walk({ line: "code-review" }, (page) => {
        seen.push(page.map((run) => run.id));

        return true;
      }),
    ).toEqual({ truncated: false });
    expect(seen).toEqual([["run-1"]]);
  });

  it("pages re-cinq/lore's runs even when the filter handed in names re-cinq/other's repo", async () => {
    const floor = new InMemoryFloorRuns();

    await new FloorRuns("re-cinq/other", floor).start("code-review", {
      startItems: SCHEDULED,
    });
    const otherRepo = { line: "code-review", repo: "github.com/re-cinq/other" };

    expect(
      await new FloorRuns("re-cinq/lore", floor).page(otherRepo),
    ).toMatchObject({ items: [] });
  });

  it("answers null for run-9, which the floor does not have", async () => {
    expect(
      await new FloorRuns("re-cinq/lore", new InMemoryFloorRuns()).get("run-9"),
    ).toBeNull();
  });

  it("refuses to cancel run-9, which the floor does not have, and cancels nothing", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const { run } = await lore.start("code-review", { startItems: SCHEDULED });

    await expect(lore.cancel("run-9", "superseded")).rejects.toThrow(
      new Error("re-cinq/lore has no run run-9 to cancel"),
    );
    expect(await lore.get(run.id)).toMatchObject({ run: { outcome: null } });
  });
});

describe("FloorRuns.visits", () => {
  const REVIEWED = [{ nodeId: "review", report: { outcome: "success" } }];

  it("reads the review visit of re-cinq/lore's run-1", async () => {
    const floor = new InMemoryFloorRuns();
    const lore = new FloorRuns("re-cinq/lore", floor);
    const { run } = await lore.start("code-review", { startItems: SCHEDULED });

    floor.visit(run.id, REVIEWED);

    expect(await lore.visits(run.id)).toMatchObject(REVIEWED);
  });

  it("answers no visits for re-cinq/other's run-1 read through re-cinq/lore", async () => {
    const floor = new InMemoryFloorRuns();
    const { run } = await new FloorRuns("re-cinq/other", floor).start(
      "code-review",
      { startItems: SCHEDULED },
    );

    floor.visit(run.id, REVIEWED);

    expect(await new FloorRuns("re-cinq/lore", floor).visits(run.id)).toEqual(
      [],
    );
  });
});
