import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packExportMain } from "./pack-export-cli.js";
import { packExportSourcesOfCheckout } from "./pack-export-sources.js";
import { packExport } from "./pack-export.js";
import { lintPackDirectory } from "./pack-lint.js";

describe("the export of this checkout", () => {
  it("every line and agent of the export of this checkout passes pack lint", async () => {
    const target = mkdtempSync(join(tmpdir(), "pack-export-acceptance-"));

    await packExportMain([target], () => {});
    const report = await lintPackDirectory(target);

    expect(report.refused).toEqual([]);
  });

  it("exports plan-approve, plan-create, plan-prototype, plan-refine and plan-validate as line folders of the pack", async () => {
    const exported = packExport(await packExportSourcesOfCheckout());

    expect(
      [...exported.keys()]
        .filter((path) => /^plan-[a-z]+\/assembly-line\.yaml$/.test(path))
        .sort(),
    ).toEqual([
      "plan-approve/assembly-line.yaml",
      "plan-create/assembly-line.yaml",
      "plan-prototype/assembly-line.yaml",
      "plan-refine/assembly-line.yaml",
      "plan-validate/assembly-line.yaml",
    ]);
  });
});
