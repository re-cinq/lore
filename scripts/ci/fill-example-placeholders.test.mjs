import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const SCRIPT = new URL("./fill-example-placeholders.sh", import.meta.url)
  .pathname;
const EXAMPLE = "host: CHANGE-ME.example.com\ntoken: CHANGE-ME\nreplicas: 2\n";

function scratch() {
  const directory = mkdtempSync(join(tmpdir(), "lore-fill-"));
  const example = join(directory, "values.example.yaml");

  writeFileSync(example, EXAMPLE);

  return { directory, example };
}

describe("fill-example-placeholders.sh", () => {
  it("fills every placeholder and leaves everything else as it was", () => {
    const { directory, example } = scratch();
    const output = join(directory, "filled.yaml");

    execFileSync("bash", [SCRIPT, example, output]);
    const filled = readFileSync(output, "utf8");

    assert.equal(filled.includes("CHANGE-ME"), false);
    assert.equal(
      filled,
      EXAMPLE.replaceAll("CHANGE-ME", "render-check-value-0123456789abcdef"),
    );
  });

  it("fills the same way every time", () => {
    const { directory, example } = scratch();

    execFileSync("bash", [SCRIPT, example, join(directory, "one.yaml")]);
    execFileSync("bash", [SCRIPT, example, join(directory, "two.yaml")]);
    assert.equal(
      readFileSync(join(directory, "one.yaml"), "utf8"),
      readFileSync(join(directory, "two.yaml"), "utf8"),
    );
  });

  it("does not modify the example", () => {
    const { directory, example } = scratch();

    execFileSync("bash", [SCRIPT, example, join(directory, "filled.yaml")]);
    assert.equal(readFileSync(example, "utf8"), EXAMPLE);
  });

  it("refuses to fill an example in place", () => {
    const { example } = scratch();
    const result = spawnSync("bash", [SCRIPT, example, example], {
      encoding: "utf8",
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[lore\] refusing to fill/);
    assert.equal(readFileSync(example, "utf8"), EXAMPLE);
  });

  it("says so when the example does not exist", () => {
    const { directory } = scratch();
    const result = spawnSync(
      "bash",
      [SCRIPT, join(directory, "missing.yaml"), join(directory, "out.yaml")],
      { encoding: "utf8" },
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[lore\] no values file/);
  });
});
