import { existsSync } from "node:fs";
import pg from "pg";

/** DATABASE_URL from the environment, else from .env; fails loudly when missing. */
export function databaseUrl(): string {
  if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const url = process.env.DATABASE_URL;
  if (!url)
    throw new Error("Integration tests need DATABASE_URL: run `npm run db:up` and `npm run db:migrate`.");
  return url;
}

/**
 * Runs `fn` in a transaction that is always rolled back, so tests leave nothing behind.
 * The transaction first empties every table but the append-only journal (TRUNCATE is
 * rolled back too), so the tests also pass on a dev database loaded with `npm run db:seed`.
 */
export async function rolledBack<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "select string_agg(format('%I', tablename), ', ') as list from pg_tables where schemaname = 'public' and tablename <> 'audit_events'",
    );
    if (rows[0].list) await client.query(`truncate ${rows[0].list}`);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

/** The PostgreSQL error code of `sql` (run in a savepoint, so the transaction goes on), or null. */
export async function errorCodeOf(
  client: pg.PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<string | null> {
  await client.query("SAVEPOINT probe");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT probe");
    return null;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT probe");
    return (error as { code?: string }).code ?? "unknown";
  }
}

/** APP_DATABASE_URL (the app's own login, B-03) from the environment, else from .env. */
export function appDatabaseUrl(): string {
  if (!process.env.APP_DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
  const url = process.env.APP_DATABASE_URL;
  if (!url)
    throw new Error("Integration tests need APP_DATABASE_URL: run `npm run db:up` and `npm run db:migrate`.");
  return url;
}
