import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import {
  getTemplate,
  loadTemplates,
  loadedTemplateNames,
} from "./context-assembly-templates.js";
import { assemblyRun } from "./context-assembly-pipeline.js";

describe("getTemplate fallback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns naming the unknown template and returns the default template", () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-gettpl-"));

    writeFileSync(
      join(dir, "default.yaml"),
      stringify({
        name: "default",
        description: "d",
        sections: [{ header: "Conventions", source: "repo", priority: 1 }],
      }),
    );
    loadTemplates(dir);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const template = getTemplate("no-such-template");
      const warnings = warnSpy.mock.calls.map((c) => c.join(" ")).join(" ");

      expect({
        name: template.name,
        warned: warnings.includes("no-such-template"),
        listed: loadedTemplateNames().includes("default"),
      }).toEqual({ name: "default", warned: true, listed: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("assemblyRun records the resolved fallback template name", () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-run-tpl-"));

    writeFileSync(
      join(dir, "default.yaml"),
      stringify({
        name: "default",
        description: "d",
        sections: [{ header: "Conventions", source: "repo", priority: 1 }],
      }),
    );
    loadTemplates(dir);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const run = assemblyRun("q", { templateName: "bogus" });

      expect(run.templateName).toBe("default");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
