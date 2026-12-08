import { describe, expect, it } from "vitest";
import { InMemoryKnowledgeLayer } from "./knowledge-layer-memory.js";
import { knowledgeWriterCases } from "./test-helpers/knowledge-writer-cases.js";
import {
  EVERY_REPO_ENTRY,
  REPO,
} from "./test-helpers/knowledge-writer-fixtures.js";

knowledgeWriterCases("the in-memory knowledge layer", () => {
  const refused = new Set<string>();
  const layer = new InMemoryKnowledgeLayer((key) =>
    refused.has(key) ? "refused by the test" : null,
  );

  return {
    writer: layer,
    refuse: (key) => refused.add(key),
    provisioned: (scope) => layer.holds(scope),
  };
});

describe("the in-memory knowledge layer reads what it was written", () => {
  const documents = EVERY_REPO_ENTRY.filter(
    (entry) => entry.type === "document",
  );

  it("fetches doc:specs/mirror/spec.md as found once written, and as not_found once removed", async () => {
    const layer = new InMemoryKnowledgeLayer();

    await layer.write(REPO, documents);
    const written = await layer.fetch(REPO, "docs", "doc:specs/mirror/spec.md");

    await layer.remove(REPO, [
      { type: "document", path: "specs/mirror/spec.md" },
    ]);

    expect({
      written: written.status,
      removed: await layer.fetch(REPO, "docs", "doc:specs/mirror/spec.md"),
    }).toEqual({ written: "found", removed: { status: "not_found" } });
  });

  it("finds the written spec by a word of its text, labelled docs under its key", async () => {
    const layer = new InMemoryKnowledgeLayer();

    await layer.write(REPO, documents);
    const found = await layer.search(REPO, "pushes every spec", {
      kinds: ["docs"],
      window: { topK: 10, offset: 0 },
    });

    expect(
      found.status === "ok" &&
        found.hits.map(({ kind, key }) => ({ kind, key })),
    ).toEqual([{ kind: "docs", key: "doc:specs/mirror/spec.md" }]);
  });

  it("drops memory:claude/runner when the memory is written again as no longer live", async () => {
    const layer = new InMemoryKnowledgeLayer();
    const memory = EVERY_REPO_ENTRY.flatMap((entry) =>
      entry.type === "memory" ? [entry.memory] : [],
    );

    await layer.write(
      REPO,
      memory.map((one) => ({ type: "memory", memory: one })),
    );
    await layer.write(
      REPO,
      memory.map((one) => ({
        type: "memory",
        memory: { ...one, live: false },
      })),
    );

    expect(await layer.fetch(REPO, "memories", "memory:claude/runner")).toEqual(
      { status: "not_found" },
    );
  });

  it("fetches the spec written to re-cinq/lore under RE-CINQ/Lore, since a repository's name is matched without regard to case", async () => {
    const layer = new InMemoryKnowledgeLayer();

    await layer.write(REPO, documents);

    expect(
      (
        await layer.fetch(
          { repo: "RE-CINQ/Lore" },
          "docs",
          "doc:specs/mirror/spec.md",
        )
      ).status,
    ).toBe("found");
  });

  it("answers not_set_up to a search and a fetch of a store never written", async () => {
    const layer = new InMemoryKnowledgeLayer();

    expect({
      search: await layer.search(REPO, "spec", {
        kinds: ["docs"],
        window: { topK: 10, offset: 0 },
      }),
      fetch: await layer.fetch(REPO, "docs", "doc:specs/mirror/spec.md"),
    }).toEqual({
      search: { status: "not_set_up" },
      fetch: { status: "not_set_up" },
    });
  });

  it("pages two matching specs one at a time, telling there is more after the first and none after the second", async () => {
    const layer = new InMemoryKnowledgeLayer();
    const [spec] = documents.flatMap((entry) =>
      entry.type === "document" ? [entry.document] : [],
    );

    await layer.write(REPO, [
      { type: "document", document: spec! },
      {
        type: "document",
        document: { ...spec!, path: "specs/other/spec.md" },
      },
    ]);
    const pages = await Promise.all(
      [0, 1].map((offset) =>
        layer.search(REPO, "pushes every spec", {
          kinds: ["docs"],
          window: { topK: 1, offset },
        }),
      ),
    );

    expect(
      pages.map((page) =>
        page.status === "ok"
          ? { keys: page.hits.map((hit) => hit.key), hasMore: page.hasMore }
          : page.status,
      ),
    ).toEqual([
      { keys: ["doc:specs/mirror/spec.md"], hasMore: true },
      { keys: ["doc:specs/other/spec.md"], hasMore: false },
    ]);
  });
});
