/**
 * Applies the migrations in drizzle/ to DATABASE_URL (B-02):
 *   npm run db:migrate
 * Reads DATABASE_URL from the environment, else from .env (created by `npm run db:up`).
 * Applied migrations are skipped, so running it again changes nothing. Forward-only:
 * there are no down migrations (docs/plans/phase-b.md). Plain Node, works on Windows.
 *
 * Then it creates or updates the app's own login (B-03, docs/BACKEND.md §8.1, §14):
 * APP_DB_USER with APP_DB_PASSWORD, a member of the group role `casaprumo_app`, so the
 * app never connects as the owner of the tables. The password is sent as a SCRAM
 * verifier, never in plain text, so it cannot end up in a server log.
 * Then it installs or upgrades the background job tables (pg-boss, B-07) in their own schema
 * `pgboss` and gives the app role `casaprumo_app` read/write on them, so the worker runs without
 * the right to create tables. pg-boss versions its own schema; nothing of it is in drizzle/.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { PgBoss } from "pg-boss";

/** Same name as JOBS_SCHEMA in src/server/jobs/types.ts. */
const JOBS_SCHEMA = "pgboss";

// Variables already set in the environment win over .env (loadEnvFile never overrides them).
// When DATABASE_URL comes from the environment (a server, CI), the app login comes from
// the environment too: a local .env must never set the login of another database.
const appFromEnv = {
  user: process.env.APP_DB_USER,
  password: process.env.APP_DB_PASSWORD,
  external: Boolean(process.env.DATABASE_URL),
};
if (existsSync(".env")) process.loadEnvFile(".env");
if (appFromEnv.external) {
  process.env.APP_DB_USER = appFromEnv.user ?? "";
  process.env.APP_DB_PASSWORD = appFromEnv.password ?? "";
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

/** PostgreSQL's SCRAM-SHA-256 verifier for `password` (RFC 5802/7677, 4096 iterations). */
function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** Creates APP_DB_USER, or updates its password and rights; refuses a role that could bypass them. */
async function ensureAppLogin(pool: pg.Pool): Promise<void> {
  const user = process.env.APP_DB_USER?.trim() ?? "";
  const password = process.env.APP_DB_PASSWORD ?? "";
  if (!user) {
    console.warn(
      "APP_DB_USER is not set: the app's own database login was not created (see .env.example). " +
        "With DATABASE_URL set in the environment, set APP_DB_USER and APP_DB_PASSWORD there too.",
    );
    return;
  }
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(user) || user === "casaprumo_app")
    throw new Error(`APP_DB_USER "${user}": use lower-case letters, digits and _, not casaprumo_app.`);
  // Printable ASCII only: SASLprep would change other characters and the login would fail.
  if (password.length < 16 || !/^[\x21-\x7e]+$/.test(password))
    throw new Error("APP_DB_PASSWORD must be at least 16 printable ASCII characters without spaces.");

  const { rows } = await pool.query<{ me: string; exists: boolean; superuser: boolean; owns: boolean }>(
    `select current_user as me,
            exists (select from pg_roles where rolname = $1) as exists,
            coalesce((select rolsuper or rolbypassrls from pg_roles where rolname = $1), false) as superuser,
            exists (select from pg_class c join pg_roles r on r.oid = c.relowner
                     where r.rolname = $1 and c.relnamespace = 'public'::regnamespace) as owns`,
    [user],
  );
  const state = rows[0];
  if (user === state.me) throw new Error("APP_DB_USER must differ from the owner in DATABASE_URL.");
  if (state.superuser) throw new Error(`APP_DB_USER "${user}" is a superuser; pick another name.`);
  if (state.owns) throw new Error(`APP_DB_USER "${user}" owns tables; pick another name.`);

  const verifier = scramVerifier(password);
  const statement = state.exists
    ? "alter role %I with login nocreatedb nocreaterole noreplication password %L"
    : "create role %I with login nocreatedb nocreaterole noreplication inherit password %L";
  const built = await pool.query<{ sql: string }>("select format($1, $2::text, $3::text) as sql", [
    statement,
    user,
    verifier,
  ]);
  await pool.query(built.rows[0].sql);
  const grant = await pool.query<{ sql: string }>(
    "select format('grant casaprumo_app to %I', $1::text) as sql",
    [user],
  );
  await pool.query(grant.rows[0].sql);
  console.log(`App database login "${user}" is ready (member of casaprumo_app).`);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: "drizzle" });
    console.log("Database is up to date.");
  } catch (error) {
    console.error(
      "Migration failed; this run applied nothing (all pending migrations run in one transaction).\n",
      error,
    );
    process.exitCode = 1;
  }
  if (!process.exitCode) await ensureAppLogin(pool);
} catch (error) {
  console.error("The migrations are applied, but the app's database login could not be set up:\n", error);
  process.exitCode = 1;
}

if (!process.exitCode) {
  try {
    await installJobTables(url, pool);
    console.log("Job tables are up to date.");
  } catch (error) {
    console.error("Installing the background job tables (pg-boss) failed.\n", error);
    process.exitCode = 1;
  }
}
await pool.end();

async function installJobTables(connectionString: string, client: pg.Pool) {
  // start() with migrate on (the default) creates the schema or brings it to this pg-boss version.
  const boss = new PgBoss({
    connectionString,
    schema: JOBS_SCHEMA,
    max: 1,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  boss.on("error", (error) => console.error(error));
  await boss.start();
  await boss.stop({ graceful: false });

  // casaprumo_app comes from drizzle/0002; the grants repeat harmlessly on every run.
  for (const sql of [
    `GRANT USAGE ON SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${JOBS_SCHEMA} TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO casaprumo_app`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${JOBS_SCHEMA} GRANT EXECUTE ON FUNCTIONS TO casaprumo_app`,
  ]) {
    await client.query(sql);
  }
}
