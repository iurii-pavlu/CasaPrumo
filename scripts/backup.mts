/**
 * Backups by hand (B-36a, docs/adr/0009-backups-local.md). Plain Node with scripts/ts-paths.mts,
 * works on Windows; needs Docker Desktop running and `npm run db:up` done.
 *   npm run backup              make a base backup now and record it (same code as the 03:00 job)
 *   npm run backup -- list      the base backups on this machine, newest last
 *   npm run backup -- status    is WAL archiving keeping up (the ~5 minute promise)
 * Reads DATABASE_URL from the environment, else from .env.
 */
import { existsSync } from "node:fs";
import { createDb } from "@/db/client";
import {
  DockerComposeDriver,
  evaluateWal,
  readArchiverStatus,
  runBaseBackup,
  type BaseBackup,
} from "@/server/backups";
import { telegramClient } from "@/server/jobs/backups";

if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

const command = process.argv[2] ?? "now";
const driver = new DockerComposeDriver();
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const describe = (b: BaseBackup) =>
  `${b.name}  ${b.finishTime.toISOString()}  ${size(b.compressedSize)} (database ${size(b.uncompressedSize)})${b.userData ? `  ${b.userData.source}` : ""}`;

const db = createDb(url, 1);
try {
  if (command === "now") {
    console.log("Making a base backup (WAL-G in the postgres container)…");
    const result = await runBaseBackup(db, {
      driver,
      source: "manual",
      attempt: 1,
      alertOnFailure: false,
      client: telegramClient,
    });
    console.log(
      `Done: ${describe(result.backup)}\nchecksum ${result.checksum}\nrecorded in backup_runs (${result.runId}).`,
    );
    if (result.offsite.state === "waiting_for_encryption")
      console.log(
        "Offsite variables are set; the encrypted offsite copy starts with B-36b. Nothing was sent.",
      );
  } else if (command === "list") {
    const list = await driver.listBase();
    console.log(
      list.length === 0 ? "No base backups yet: run `npm run backup`." : list.map(describe).join("\n"),
    );
  } else if (command === "status") {
    const status = await readArchiverStatus(db);
    const health = evaluateWal(status, new Date());
    console.log(
      health.ok
        ? `WAL archiving OK: ${status.archivedCount} files since the database started, last ${status.lastArchivedWal ?? "none yet"} at ${status.lastArchivedAt?.toISOString() ?? "-"}.`
        : `WAL archiving NOT OK: ${health.message}`,
    );
    if (!health.ok) process.exitCode = 1;
  } else {
    console.error("Usage: npm run backup [-- list | status]");
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Backup ${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
