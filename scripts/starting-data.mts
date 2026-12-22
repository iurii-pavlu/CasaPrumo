/**
 * Loads the starting data of a new installation once (B-47 blocker B3, docs/RUNBOOK_INSTALL.md):
 *   npm run starting-data -- deploy/starting-data.json [--check]
 *   (on the server: sh deploy/panel.sh starting-data deploy/starting-data.json [--check])
 * Reads the file (or stdin when the path is `-`), checks all of it and lists every problem;
 * `--check` stops there and writes nothing. Otherwise writes cities, stages, price steps, services,
 * templates and the quote settings in one journalled transaction, refused once any of them exist.
 * Connects as the app's own login (APP_DATABASE_URL from the environment, else from .env).
 * Plain Node with scripts/ts-paths.mts, works on Windows.
 */
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { assertAppRole, createAppDb } from "@/server/db";
import { checkStartingData, loadStartingData } from "@/server/setup/starting-data";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { check: { type: "boolean", default: false } },
});
const [path] = positionals;
if (!path || positionals.length > 1) {
  console.error("Usage: npm run starting-data -- <file.json | -> [--check]");
  process.exit(1);
}

let input: unknown;
try {
  const raw = path === "-" ? readFileSync(0, "utf8") : readFileSync(path, "utf8");
  input = JSON.parse(raw.replace(/^\uFEFF/, ""));
} catch (error) {
  console.error(
    `Cannot read ${path === "-" ? "the file from stdin" : path} as JSON: ${(error as Error).message}`,
  );
  console.error("Nothing changed.");
  process.exit(1);
}

function refuse(problems: string[]): void {
  console.error(`The file is not ready (${problems.length} problem(s)); nothing changed:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exitCode = 1;
}

if (values.check) {
  const checked = checkStartingData(input);
  if (checked.ok) {
    const d = checked.data;
    console.log(
      `File OK: ${d.cities.length} cities, ${d.stages.length} stages, ${d.priceSteps.length} price steps, ${d.services.length} services, ${d.templates.length} templates. Nothing written (--check).`,
    );
  } else refuse(checked.problems);
} else {
  if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const db = createAppDb();
  try {
    await assertAppRole(db);
    const result = await loadStartingData(db, input);
    if (result.status === "ok") {
      const c = result.counts;
      console.log(
        `Starting data loaded: ${c.cities} cities, ${c.stages} stages, ${c.priceSteps} price steps, ${c.services} services, ${c.templates} templates.`,
      );
      if (result.keptSettings.length)
        console.log(`Kept as saved in Settings (not overwritten): ${result.keptSettings.join(", ")}.`);
    } else if (result.status === "invalid") refuse(result.problems);
    else {
      console.error(
        `Starting data is already there (${result.tables.join(", ")}), so this command does nothing (it runs once; the quote rules and travel fees are changed in Settings → Компания). Nothing changed.`,
      );
      process.exitCode = 1;
    }
  } finally {
    await db.$client.end();
  }
}
