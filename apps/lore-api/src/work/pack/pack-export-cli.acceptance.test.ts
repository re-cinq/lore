import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { packExportMain } from "./pack-export-cli.js";

describe("packExportMain into a client pack", () => {
  it("leaves ours/acme-flow/assembly-line.yaml and floor-collection.yaml with groups in place, or refuses to run", async () => {
    const oursLine = `line:
  id: acme-flow
stations: {}
`;
    const collectionWithGroups = `host_keys:
  - execution_mode
  - review_required
groups:
  - ours
  - stock
`;
    const target = mkdtempSync(join(tmpdir(), "pack-export-client-"));
    const oursLinePath = join(target, "ours/acme-flow/assembly-line.yaml");
    const collectionPath = join(target, "floor-collection.yaml");

    mkdirSync(dirname(oursLinePath), { recursive: true });
    writeFileSync(oursLinePath, oursLine);
    writeFileSync(collectionPath, collectionWithGroups);

    try {
      const exitCode = await packExportMain([target], () => {});
      const exported = exitCode === 0 && existsSync(join(target, "README.md"));
      const refused = exitCode !== 0;

      expect({
        preservedOrRefused: exported || refused,
        oursLine: existsSync(oursLinePath)
          ? readFileSync(oursLinePath, "utf8")
          : null,
        collection: existsSync(collectionPath)
          ? readFileSync(collectionPath, "utf8")
          : null,
      }).toEqual({
        preservedOrRefused: true,
        oursLine,
        collection: collectionWithGroups,
      });
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });
});
