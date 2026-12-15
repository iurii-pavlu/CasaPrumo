import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Integration tests against a real PostgreSQL (docs/BACKEND.md §13):
 *   npm run db:up && npm run db:migrate && npm run test:integration
 * They need DATABASE_URL (from the environment or .env) on a migrated database and
 * leave no data behind: every test runs in a transaction that is rolled back.
 */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    // One database: files run one after another.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
