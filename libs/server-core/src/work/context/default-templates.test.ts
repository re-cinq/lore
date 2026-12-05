import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getTemplate } from "@re-cinq/lore-shared/project/knowledge/context-assembly-templates.js";
import {
  defaultTemplatesDir,
  loadDefaultTemplates,
} from "./context-assembly.js";

function layout(...folders: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "lore-templates-"));

  for (const folder of folders) {
    mkdirSync(join(root, folder), { recursive: true });
  }

  return root;
}

describe("defaultTemplatesDir", () => {
  it("answers dist/templates for a bundle at dist/index.js with a templates folder beside it", () => {
    const root = layout("dist/templates");

    expect(defaultTemplatesDir(join(root, "dist"))).toBe(
      join(root, "dist/templates"),
    );
  });

  it("answers libs/server-core/templates from src/work/context", () => {
    const root = layout("src/work/context", "templates");

    expect(defaultTemplatesDir(join(root, "src/work/context"))).toBe(
      join(root, "templates"),
    );
  });

  it("answers libs/server-core/templates from dist/work/context", () => {
    const root = layout("dist/work/context", "templates");

    expect(defaultTemplatesDir(join(root, "dist/work/context"))).toBe(
      join(root, "templates"),
    );
  });

  it("prefers the folder beside the module when the package's folder exists too", () => {
    const root = layout("dist/work/context/templates", "templates");

    expect(defaultTemplatesDir(join(root, "dist/work/context"))).toBe(
      join(root, "dist/work/context/templates"),
    );
  });

  it("answers the package's folder, three levels up, when no templates folder exists anywhere", () => {
    const root = layout("a/b/c");

    expect(defaultTemplatesDir(join(root, "a/b/c"))).toBe(
      join(root, "templates"),
    );
  });
});

describe("loadDefaultTemplates", () => {
  it("loads default, implementation, research and review from the source tree", () => {
    loadDefaultTemplates();

    expect(
      ["default", "implementation", "research", "review"].map(
        (name) => getTemplate(name).name,
      ),
    ).toEqual(["default", "implementation", "research", "review"]);
  });
});
