import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(
  fileURLToPath(new URL("./RepoHeader.module.css", import.meta.url)),
  "utf8",
);

describe("RepoHeader.module.css", () => {
  it("sets the tagline in bold", () => {
    expect(css).toMatch(/\n\.desc \{[^}]*\n {2}font-weight: var\(--fw-bold\);/);
  });
});
