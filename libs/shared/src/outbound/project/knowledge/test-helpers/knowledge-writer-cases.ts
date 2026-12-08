// The cases every knowledge layer's write side answers alike (specs/utopia-graph-mirror FR21.18), run against the Utopia adapter and the in-memory double: each names what it writes and what the port answers, never how a layer stores it.

import { describe, expect, it } from "vitest";
import type { KnowledgeKind, KnowledgeScope } from "../knowledge-port.js";
import type { KnowledgeWriter } from "../knowledge-write.js";
import {
  EVERY_REPO_ENTRY,
  EVERY_REPO_KEY,
  ORG,
  REMOVALS,
  REPO,
  entriesOf,
  everyTestPassed,
  issueSevenClosed,
  runnerImportingParse,
} from "./knowledge-writer-fixtures.js";

/** A writer under test, a key it is to refuse, and the kinds a scope holds a store of. */
export interface WriterHarness {
  writer: KnowledgeWriter;
  /** The writes of keys this names fail; the rest land. */
  refuse(key: string): void;
  /** The kinds a store was made for in the scope. */
  provisioned(scope: KnowledgeScope): Promise<KnowledgeKind[]>;
}

type MakeHarness = () => WriterHarness;

export function knowledgeWriterCases(
  name: string,
  makeHarness: MakeHarness,
): void {
  describe(`${name}: the knowledge layer's write side`, () => {
    for (const run of WRITE_CASES) {
      run(makeHarness);
    }
  });
}

function landsEveryKey(makeHarness: MakeHarness): void {
  it("lands every key of a document, a source file, a test report, a commit, an issue, a pull request, a tag, a release, a memory and an episode", async () => {
    const { writer } = makeHarness();
    const outcome = await writer.write(REPO, EVERY_REPO_ENTRY);

    expect({ landed: sorted(outcome.landed), failed: outcome.failed }).toEqual({
      landed: sorted(EVERY_REPO_KEY),
      failed: [],
    });
  });
}

function namesTheRefusedKey(makeHarness: MakeHarness): void {
  it("names commit:abc123…, which the layer refuses, under failed with its reason, and lands issue:7 beside it", async () => {
    const harness = makeHarness();

    harness.refuse("commit:abc1230000000000000000000000000000000000");
    const outcome = await harness.writer.write(
      REPO,
      entriesOf(["commit", "tracked"]),
    );

    expect({
      landed: sorted(outcome.landed),
      failed: outcome.failed.map((failure) => failure.key),
      reasons: outcome.failed.every((failure) => failure.reason !== ""),
    }).toEqual({
      landed: ["issue:7", "pull:12"],
      failed: ["commit:abc1230000000000000000000000000000000000"],
      reasons: true,
    });
  });
}

function provisionsOnFirstWrite(makeHarness: MakeHarness): void {
  it("makes no store for a write with nothing in it, and the store of history on the first commit", async () => {
    const harness = makeHarness();

    await harness.writer.write(REPO, []);
    const before = await harness.provisioned(REPO);

    await harness.writer.write(REPO, entriesOf(["commit"]));

    expect({
      before,
      after: (await harness.provisioned(REPO)).includes("history"),
    }).toEqual({ before: [], after: true });
  });
}

function answersUnchanged(makeHarness: MakeHarness): void {
  it("answers unchanged, and nothing created, for issue:7 written again as it was", async () => {
    const { writer } = makeHarness();
    const issue = entriesOf(["tracked"]).slice(0, 1);

    await writer.write(REPO, issue);
    const again = await writer.write(REPO, issue);

    expect({
      landed: again.landed,
      created: again.created,
      unchanged: again.unchanged > 0,
    }).toEqual({ landed: ["issue:7"], created: 0, unchanged: true });
  });
}

function answersUnchangedForEveryType(makeHarness: MakeHarness): void {
  it("answers nothing created and nothing updated for one entry of every type written again as it was, each key landed", async () => {
    const { writer } = makeHarness();

    await writer.write(REPO, EVERY_REPO_ENTRY);
    const again = await writer.write(REPO, EVERY_REPO_ENTRY);

    expect({
      landed: sorted(again.landed),
      created: again.created,
      updated: again.updated,
    }).toEqual({ landed: sorted(EVERY_REPO_KEY), created: 0, updated: 0 });
  });
}

function removesTheOrgsMemory(makeHarness: MakeHarness): void {
  it("removes memory claude/runner from the org's store it was written to", async () => {
    const { writer } = makeHarness();

    await writer.write(ORG, entriesOf(["memory"]));
    const outcome = await writer.remove(ORG, [
      { type: "memory", agentId: "claude", key: "runner" },
    ]);

    expect({ landed: outcome.landed, failed: outcome.failed }).toEqual({
      landed: ["memory:claude/runner"],
      failed: [],
    });
  });
}

function removesByKey(makeHarness: MakeHarness): void {
  it("removes the document, the source file, the test file and the memory it wrote, each key landed", async () => {
    const { writer } = makeHarness();

    await writer.write(REPO, EVERY_REPO_ENTRY);
    const outcome = await writer.remove(REPO, REMOVALS);

    expect({ landed: sorted(outcome.landed), failed: outcome.failed }).toEqual({
      landed: sorted([
        "doc:specs/mirror/spec.md",
        "code:src/runner.ts",
        "test:src/runner.test.ts",
        "memory:claude/runner",
      ]),
      failed: [],
    });
  });
}

function writesTheOrgsMemory(makeHarness: MakeHarness): void {
  it("writes a memory of the org to the org's own store", async () => {
    const harness = makeHarness();
    const outcome = await harness.writer.write(ORG, entriesOf(["memory"]));

    expect({
      landed: outcome.landed,
      provisioned: await harness.provisioned(ORG),
    }).toEqual({ landed: ["memory:claude/runner"], provisioned: ["memories"] });
  });
}

function writesTheOrgsEpisode(makeHarness: MakeHarness): void {
  it("writes an episode of the org to the org's own store", async () => {
    const harness = makeHarness();
    const outcome = await harness.writer.write(ORG, entriesOf(["episode"]));

    expect({
      landed: outcome.landed,
      provisioned: await harness.provisioned(ORG),
    }).toEqual({ landed: ["episode:ep-1"], provisioned: ["episodes"] });
  });
}

function refusesOtherKindsInTheOrg(makeHarness: MakeHarness): void {
  it("names a commit written to the org's store failed, since it keeps only memories and episodes, and lands the memory beside it", async () => {
    const { writer } = makeHarness();
    const outcome = await writer.write(ORG, entriesOf(["commit", "memory"]));

    expect({ landed: outcome.landed, failed: outcome.failed }).toEqual({
      landed: ["memory:claude/runner"],
      failed: [
        {
          key: "commit:abc1230000000000000000000000000000000000",
          reason: expect.stringContaining(
            "the org's store keeps only memories and episodes",
          ),
        },
      ],
    });
  });
}

function refusesRemovingFilesFromTheOrg(makeHarness: MakeHarness): void {
  it("names code:src/runner.ts removed from the org's store failed, since it keeps only memories and episodes", async () => {
    const { writer } = makeHarness();
    const outcome = await writer.remove(ORG, [
      { type: "code_file", path: "src/runner.ts" },
    ]);

    expect({ landed: outcome.landed, failed: outcome.failed }).toEqual({
      landed: [],
      failed: [
        {
          key: "code:src/runner.ts",
          reason: expect.stringContaining(
            "the org's store keeps only memories and episodes",
          ),
        },
      ],
    });
  });
}

function answersUpdatedOnANewResult(makeHarness: MakeHarness): void {
  it("answers updated, and nothing created, when the test of src/parse.test.ts turns from failed to passed", async () => {
    const { writer } = makeHarness();

    await writer.write(REPO, entriesOf(["test_report"]));
    const again = await writer.write(REPO, [everyTestPassed()]);

    expect({ created: again.created, updated: again.updated > 0 }).toEqual({
      created: 0,
      updated: true,
    });
  });
}

function answersUpdatedOnANewImport(makeHarness: MakeHarness): void {
  it("answers updated, and nothing created, when src/runner.ts only gains an import of ./parse.js", async () => {
    const { writer } = makeHarness();

    await writer.write(REPO, entriesOf(["code_file"]));
    const again = await writer.write(REPO, [runnerImportingParse()]);

    expect({ created: again.created, updated: again.updated > 0 }).toEqual({
      created: 0,
      updated: true,
    });
  });
}

function answersUpdatedOnAClosedIssue(makeHarness: MakeHarness): void {
  it("answers updated, and nothing created, when issue 7 is only closed, its title and body as they were", async () => {
    const { writer } = makeHarness();

    await writer.write(REPO, [entriesOf(["tracked"])[0]!]);
    const again = await writer.write(REPO, [issueSevenClosed()]);

    expect({ created: again.created, updated: again.updated > 0 }).toEqual({
      created: 0,
      updated: true,
    });
  });
}

function sweepsAgain(makeHarness: MakeHarness): void {
  it("sweeps documents and coverage without failing, again and again", async () => {
    const { writer } = makeHarness();

    await writer.sweep(REPO, "docs");
    await writer.sweep(REPO, "coverage");

    await expect(writer.sweep(REPO, "coverage")).resolves.toBeUndefined();
  });
}

function sorted(keys: readonly string[]): string[] {
  return [...keys].sort();
}

const WRITE_CASES: ReadonlyArray<(makeHarness: MakeHarness) => void> = [
  landsEveryKey,
  namesTheRefusedKey,
  provisionsOnFirstWrite,
  answersUnchanged,
  answersUnchangedForEveryType,
  removesTheOrgsMemory,
  removesByKey,
  writesTheOrgsMemory,
  writesTheOrgsEpisode,
  refusesOtherKindsInTheOrg,
  refusesRemovingFilesFromTheOrg,
  answersUpdatedOnANewResult,
  answersUpdatedOnANewImport,
  answersUpdatedOnAClosedIssue,
  sweepsAgain,
];
