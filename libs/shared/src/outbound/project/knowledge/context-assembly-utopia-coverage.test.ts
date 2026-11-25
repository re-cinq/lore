import { describe, it, expect } from "vitest";
import {
  COVERAGE_SECTIONS,
  coverageItems,
} from "./context-assembly-utopia-coverage.js";
import type { SearchHit } from "../../../domain/utopia/read-shapes.js";

const hit = (externalId: string): SearchHit => ({
  chunkId: "c1",
  documentId: "d1",
  seq: 0,
  text: "tail of a split item",
  filename: externalId,
  sourceId: "src-cov",
  externalId,
  score: 0.5,
  bm25Rank: 1,
  vectorRank: null,
});

const code = COVERAGE_SECTIONS.code;

describe("coverageItems", () => {
  it("names source_path src/a.ts for code:src/a.ts.2 and keeps no stmt: or test: hit", async () => {
    const codeItems = await coverageItems(
      [
        hit("code:src/a.ts.2"),
        hit("stmt:specs/a/spec.md#0003"),
        hit("test:src/a.test.ts#1e7912b3"),
      ],
      "src-cov",
      code!,
    );

    expect(codeItems.map((source) => source.source_path)).toEqual(["src/a.ts"]);
  });

  it("offers no coupling section, which reads the trace port under every store", () => {
    expect(COVERAGE_SECTIONS.coupling).toBeUndefined();
  });
});
