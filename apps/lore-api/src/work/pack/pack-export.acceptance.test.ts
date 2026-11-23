import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packExportMain } from "./pack-export-cli.js";
import { lintPackDirectory } from "./pack-lint.js";

describe("the export of this checkout", () => {
  it("every line and agent of the export of this checkout passes pack lint", async () => {
    const target = mkdtempSync(join(tmpdir(), "pack-export-acceptance-"));

    await packExportMain([target], () => {});
    const report = await lintPackDirectory(target);

    expect(report.refused).toEqual([]);
  });
});
