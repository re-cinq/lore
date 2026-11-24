import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/integration-tests/**/*.test.ts"],
    // These files DELETE from the database LORE_DB_* names: nothing runs unless the environment opted in to a test database.
    globalSetup: ["./src/integration-test-database.ts"],
    setupFiles: ["../../tools/vitest/test-database-guard.ts"],
    // Every file shares one Postgres, so files run one after another: side by side, one file's write lands in another's read.
    fileParallelism: false,
    testTimeout: 30000,
  },
});
