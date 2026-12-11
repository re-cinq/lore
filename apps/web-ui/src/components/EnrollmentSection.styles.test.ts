import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sheet = readFileSync(
  fileURLToPath(new URL("./EnrollmentSection.module.css", import.meta.url)),
  "utf8",
);

describe("EnrollmentSection.module.css", () => {
  it("zeroes the Enrollment heading's margin with a rule that outranks the card's own h3 margin, so the help marker sits level with the title", () => {
    expect(sheet).toMatch(/\n\.header \.heading \{\n {2}margin: 0;\n\}/);
  });
});
