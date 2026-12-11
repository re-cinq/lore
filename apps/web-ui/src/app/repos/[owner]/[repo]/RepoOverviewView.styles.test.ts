import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(
  fileURLToPath(new URL("./RepoOverviewView.module.css", import.meta.url)),
  "utf8",
);

describe("RepoOverviewView.module.css recent tasks", () => {
  it("lays the task list out as one grid whose rows share its columns, so status, pull request and time line up", () => {
    expect(css).toMatch(
      /\n\.taskList \{\n {2}display: grid;\n {2}grid-template-columns: minmax\(0, 1fr\) repeat\(3, max-content\);/,
    );
    expect(css).toMatch(
      /\n\.taskRow \{\n {2}display: grid;\n {2}grid-column: 1 \/ -1;\n {2}grid-template-columns: subgrid;/,
    );
  });

  it("clamps a task's title to two lines", () => {
    expect(css).toMatch(/\n\.taskTitle \{[^}]*\n {2}line-clamp: 2;/);
  });
});
