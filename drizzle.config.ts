/**
 * drizzle-kit: `npm run db:generate` writes a migration into drizzle/ from the
 * schema in src/db/schema; `npm run db:migrate` (scripts/migrate.mts) applies them.
 * Migrations are forward-only (docs/plans/phase-b.md): a merged one is never edited.
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});
