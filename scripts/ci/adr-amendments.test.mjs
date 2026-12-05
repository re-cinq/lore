import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function amendmentOf(adr, heading) {
  const sections = readFileSync(`adrs/${adr}`, "utf8").split(/^## /m);

  return sections.find((section) => section.startsWith(heading));
}

const MIRROR_NPM = amendmentOf(
  "ADR-055-public-mirror-by-fast-forward.md",
  "Amendment 2026-12-05: the npm packages are built on the public repository",
);

test("ADR-055 names @re-cinq/lore-mcp and @re-cinq/lore-sdk as the only release artifacts built on the public repository", () => {
  assert.match(MIRROR_NPM, /`@re-cinq\/lore-sdk` from `libs\/sdk`/);
  assert.match(MIRROR_NPM, /`@re-cinq\/lore-mcp` from `apps\/mcp-server`/);
  assert.match(MIRROR_NPM, /the only release artifacts built there/);
});

test("ADR-055 builds the npm packages from the v* tag, the commit the private release tagged", () => {
  assert.match(
    MIRROR_NPM,
    /`npm-publish\.yml` starts on the `v\*` tag the release pushes to the public repository and builds from that tag, which is the commit the private release tagged/,
  );
});

test("ADR-055 keeps images and charts built on the private repository", () => {
  assert.match(
    MIRROR_NPM,
    /images and charts are still built once, on the private repository/,
  );
});

test("ADR-055 says npm-publish.yml publishes @re-cinq/lore-sdk and that the job for @re-cinq/lore-mcp comes with specs/npx-install", () => {
  assert.match(
    MIRROR_NPM,
    /`npm-publish\.yml` holds the job that publishes `@re-cinq\/lore-sdk`; the job for `@re-cinq\/lore-mcp` is the one `specs\/npx-install` adds/,
  );
});

test("ADR-055's npm amendment awaits acceptance", () => {
  assert.match(MIRROR_NPM, /^Proposed; awaits acceptance\.$/m);
});

test("ADR-045 allows @re-cinq/lore-mcp and @re-cinq/lore-sdk from the Lore monorepo, published from the public mirror's tag", () => {
  const amendment = amendmentOf(
    "ADR-045-npm-package-publishing.md",
    "Amendment (2026-12-04): more than one package from the Lore monorepo",
  );

  assert.match(amendment, /`@re-cinq\/lore-mcp` from `apps\/mcp-server`/);
  assert.match(amendment, /`@re-cinq\/lore-sdk` from `libs\/sdk`/);
  assert.match(amendment, /on the `vX\.Y\.Z` release tag/);
  assert.match(
    amendment,
    /The workflow runs on the public mirror only \(ADR-055\)/,
  );
});

test("finds no amendment under a heading ADR-055 lacks", () => {
  assert.equal(
    amendmentOf(
      "ADR-055-public-mirror-by-fast-forward.md",
      "Amendment 1999-01-01: nothing",
    ),
    undefined,
  );
});
