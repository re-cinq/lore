import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["../../tools/vitest/test-database-guard.ts"],
    exclude: ["dist/**", "node_modules/**", "examples/**"],
    typecheck: { enabled: true, include: ["src/**/*.test.ts"] },
  },
});
