import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/integration-tests/**/*.test.ts"],
    // These files DELETE from the database LORE_DB_* names: nothing runs unless the environment opted in to a test database.
    globalSetup: ["./src/integration-test-database.ts"],
    setupFiles: [
      "../../tools/vitest/test-database-guard.ts",
      "../../tools/vitest/github-client-waits.ts",
    ],
    // Every file shares one Postgres, so files run one after another: side by side, one file's write lands in another's read.
    fileParallelism: false,
    // The ceiling of the repository: a slower test shortens the wait it sits in (CLAUDE.md, Developer Setup).
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});
