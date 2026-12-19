import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  chainProblems,
  scriptChain,
  workspaceManifests,
} from "./adapter-build-chain.mjs";

const REPO_ROOT = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, REPO_ROOT), "utf8");
const ADAPTER = "@re-cinq/lore-mcp";
const manifests = [
  { name: "@re-cinq/lore-sdk", dependencies: {} },
  {
    name: "@re-cinq/lore-shared",
    dependencies: { "@re-cinq/lore-sdk": "*", zod: "^4" },
  },
  { name: ADAPTER, dependencies: { "@re-cinq/lore-shared": "*" } },
  { name: "@re-cinq/lore-api", dependencies: { "@re-cinq/lore-shared": "*" } },
];

test("accepts the chain sdk, shared, mcp for an adapter that needs shared, which needs the sdk", () => {
  assert.deepEqual(
    chainProblems(["@re-cinq/lore-sdk", "@re-cinq/lore-shared", ADAPTER], {
      manifests,
      adapter: ADAPTER,
    }),
    [],
  );
});

test("names @re-cinq/lore-sdk as never built when the chain is shared, mcp", () => {
  assert.deepEqual(
    chainProblems(["@re-cinq/lore-shared", ADAPTER], {
      manifests,
      adapter: ADAPTER,
    }),
    ["@re-cinq/lore-sdk is never built, and @re-cinq/lore-shared imports it"],
  );
});

test("names @re-cinq/lore-sdk as built too late when the chain is shared, sdk, mcp", () => {
  assert.deepEqual(
    chainProblems(["@re-cinq/lore-shared", "@re-cinq/lore-sdk", ADAPTER], {
      manifests,
      adapter: ADAPTER,
    }),
    ["@re-cinq/lore-sdk is built after @re-cinq/lore-shared, which imports it"],
  );
});

test("names @re-cinq/lore-api as not needed when the chain builds it for the adapter", () => {
  assert.deepEqual(
    chainProblems(
      [
        "@re-cinq/lore-sdk",
        "@re-cinq/lore-shared",
        "@re-cinq/lore-api",
        ADAPTER,
      ],
      { manifests, adapter: ADAPTER },
    ),
    ["@re-cinq/lore-api is built, and the adapter does not need it"],
  );
});

test("reads the chain a b from a script's npm run build -w a -w b line", () => {
  assert.deepEqual(
    scriptChain('say "building"\nif npm run build -w a -w b 2>&1; then\n'),
    ["a", "b"],
  );
});

test("reads no chain from a script with no npm run build line", () => {
  assert.deepEqual(scriptChain("echo nothing\n"), []);
});

test("install.sh and lore-doctor.sh run no workspace build chain, and lore-update.sh is absent", () => {
  assert.deepEqual(scriptChain(read("scripts/install.sh")), []);
  assert.deepEqual(scriptChain(read("scripts/lore-doctor.sh")), []);
  assert.equal(existsSync(new URL("scripts/lore-update.sh", REPO_ROOT)), false);
});

test("workspaceManifests reads repository workspace dependencies and chainProblems validates build order against them", () => {
  const repoManifests = workspaceManifests(REPO_ROOT);

  assert.deepEqual(
    chainProblems(
      [
        "@re-cinq/lore-sdk",
        "@re-cinq/lore-shared",
        "@re-cinq/lore-server-core",
      ],
      { manifests: repoManifests, adapter: "@re-cinq/lore-server-core" },
    ),
    [],
  );
  assert.deepEqual(
    chainProblems(["@re-cinq/lore-shared", "@re-cinq/lore-server-core"], {
      manifests: repoManifests,
      adapter: "@re-cinq/lore-server-core",
    }),
    ["@re-cinq/lore-sdk is never built, and @re-cinq/lore-shared imports it"],
  );
});
