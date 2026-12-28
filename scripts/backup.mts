/**
 * Backups by hand (B-36a, B-36b; docs/adr/0009-backups-local.md, docs/adr/0013-backups-offsite.md).
 * Plain Node with scripts/ts-paths.mts, works on Windows; needs Docker Desktop running and
 * `npm run db:up` done.
 *   npm run backup              make a base backup now and record it (same code as the 03:00 job),
 *                               then copy it offsite, encrypted, when the BACKUP_* variables are set
 *   npm run backup -- list      the base backups on this machine, newest last
 *   npm run backup -- status    is WAL archiving keeping up (the ~5 minute promise), is the offsite copy on
 *   npm run backup -- offsite   copy new backup files offsite now (same code as the 5-minute job)
 *   npm run backup -- verify    check the newest base backup now (same code as the 03:40 job)
 *   npm run backup -- retention [--dry-run]
 *                               delete backups beyond 7 daily / 4 weekly / 12 monthly here and
 *                               offsite (same code as the 03:52 job; only after today's check passed);
 *                               --dry-run only shows what would go
 *   npm run backup -- offsite-restore --key <age key file> [--to <folder>] [--database <id>]
 *                               download and decrypt the offsite copy into the backup volume
 *                               (folder /backups/offsite-restore by default), then check it
 *   npm run backup -- files     copy new files of the storage (photos, PDFs) offsite, encrypted,
 *                               now (same code as the 03:20 job)
 *   npm run backup -- files-restore --key <age key file> [--to-bucket <bucket>] [--from <bucket>]
 *                               decrypt the offsite copy of the files into the storage (S3_BUCKET,
 *                               or another bucket of the same storage); only files missing there
 *   npm run backup -- restore [--from <folder>] [--to-time <ISO time>] [--replace]
 *                               replace THIS machine's database with a base backup of
 *                               /backups/<folder> (default offsite-restore, filled by offsite-restore),
 *                               replaying its WAL to the end or to --to-time; then migrations, the
 *                               journal check, a journal entry and the clients erased since that
 *                               backup erased again (docs/RUNBOOK_RESTORE.md, docs/LGPD.md). Refuses
 *                               a database that holds people or orders unless --replace
 *   npm run backup -- repeat-erasures
 *                               only that last step: erase again every client on the list of erased
 *                               clients in the offsite bucket whom this database holds (docs/LGPD.md)
 *   npm run backup -- restore-test [--from <folder>]
 *                               restore the newest base backup into a scratch database next to the
 *                               live one and compare them (same code as the monthly job); --from
 *                               tests a copy that offsite-restore put in /backups/<folder>
 * Reads DATABASE_URL, the BACKUP_* and S3_* variables from the environment, else from .env.
 * On the server (deploy/compose.yml) it runs in the worker's container and reaches WAL-G and age
 * through the backup agent (B-38a-2):
 *   docker compose -f deploy/compose.yml exec worker node --import ./scripts/ts-paths.mts scripts/backup.mts <command>
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createDb } from "@/db/client";
import { recordAuditEvent, systemContext, verifyAuditChain } from "@/server/audit";
import {
  archiveCopier,
  backupForRestore,
  businessRows,
  parseRestoreTime,
  checkRestoredBackups,
  localBackupDriver,
  recoveryTargetTime,
  evaluateWal,
  identityLine,
  keepErasureList,
  keyFileText,
  offsiteSystems,
  readArchiverStatus,
  readOffsiteSettings,
  restoreFilesFromOffsite,
  restoreFromOffsite,
  RESTORE_ROOT,
  runFilesCopy,
  runBackupRetention,
  runBackupVerify,
  runBaseBackup,
  runOffsiteCopy,
  runRestoreTest,
  S3OffsiteStore,
  OFFSITE_FILES,
  storageBucket,
  thisPanel,
  type BaseBackup,
  type OffsiteCopyResult,
  type StoreOutcome,
} from "@/server/backups";
import {
  eraseOffsiteCopies,
  foldersToLeaveOut,
  repeatErasures,
  saidToBeListed,
} from "@/server/clients/erase-offsite";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { fileStorage, s3SettingsFromEnv } from "@/server/files/storage";

if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

const command = process.argv[2] ?? "now";
const driver = localBackupDriver();
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const manual = systemContext("system");
const describe = (b: BaseBackup) =>
  `${b.name}  ${b.finishTime.toISOString()}  ${size(b.compressedSize)} (database ${size(b.uncompressedSize)})${b.userData ? `  ${b.userData.source}` : ""}`;

const OFF_HINT =
  "Offsite copy: OFF. Backups exist only on this machine. To turn it on, fill in BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY and BACKUP_AGE_RECIPIENT in .env (see .env.example).";

function offsiteLine(result: OffsiteCopyResult): string {
  if (result.state === "off") return OFF_HINT;
  const parts = [
    `Offsite copy OK (${result.location}): ${result.uploaded} file(s) sent now, ${size(result.bytes)} encrypted; ${result.present} already there.`,
  ];
  if (result.completed.length > 0) parts.push(`Complete offsite now: ${result.completed.join(", ")}.`);
  if (result.waiting.length > 0) parts.push(`Still being made, copied later: ${result.waiting.join(", ")}.`);
  return parts.join(" ");
}

/** The owner's age key file, or `-` for standard input (the server: `… --key - < ~/owner.key`). */
function readKey(path: string): Buffer {
  return path === "-" ? readFileSync(0) : readFileSync(path);
}

interface RestorePlan {
  store: string;
  at: Date | null;
  backup: BaseBackup;
  holdsData: boolean;
}

/**
 * Which base backup a restore uses, and whether it may go ahead (B-37b): the newest of the store,
 * or the newest that finished before --to-time; refused over a database with people or orders
 * unless --replace (that database is then kept, not deleted).
 */
async function planRestore(args: string[]): Promise<RestorePlan> {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string", default: "offsite-restore" },
      "to-time": { type: "string" },
      replace: { type: "boolean", default: false },
    },
  });
  const store = `/backups/${values.from}`;
  const at = values["to-time"] ? parseRestoreTime(values["to-time"]) : null;
  if (at && at.getTime() > Date.now())
    throw new Error(`--to-time ${values["to-time"]} is in the future: pick a moment before the mistake.`);
  const list = await driver.listBaseAt(store);
  const backup = backupForRestore(list, at);
  if (!backup)
    throw new Error(
      list.length === 0
        ? `There is no base backup in ${store}: run the offsite-restore step first (docs/RUNBOOK_RESTORE.md).`
        : `No base backup in ${store} finished before ${at?.toISOString()}.`,
    );
  // A database that does not answer (a restore before this one failed to start) cannot be
  // counted: it is replaced only with --replace, and its folder is then kept, never deleted.
  const rows = await businessRows(db).catch((error: unknown) => {
    if (!values.replace)
      throw new Error(
        `The database does not answer (${error instanceof Error ? error.message : String(error)}). If a restore before this one failed, run the same command with --replace: the current data folder is kept aside, not deleted.`,
      );
    return null;
  });
  const holdsData = rows === null || rows.users > 0 || rows.orders > 0;
  if (rows && holdsData && !values.replace)
    throw new Error(
      `This database already holds ${rows.users} person(s) and ${rows.orders} order(s). A restore replaces all of it. If that is what you want, run the same command with --replace.`,
    );
  if (rows && holdsData) await saveErasuresFirst();
  return { store, at, backup: backup, holdsData };
}

const REPEAT_BY_HAND =
  "If a client was erased at their request after the moment this backup goes back to, erase them again in the panel (docs/LGPD.md, «Backups»).";

/**
 * Before a database with data is replaced, every erasure it knows is put on the list outside it (LGPD,
 * C-30b), or the restore could not repeat it. Never stops the restore; says what is left to do by hand.
 */
async function saveErasuresFirst(): Promise<void> {
  try {
    const settings = readOffsiteSettings(process.env, { forRestore: true });
    if (!settings) return;
    const store = new S3OffsiteStore(settings);
    const { failed } = await eraseOffsiteCopies(db, store, manual, {
      copyArchive: archiveCopier({ driver }),
    });
    await keepErasureList(db, store, await thisPanel(db));
    if (failed > 0) throw new Error(`${failed} erasure(s) not finished`);
  } catch (error) {
    console.log(
      `The erased clients could not all be put on the list outside this database (${error instanceof Error ? error.message : String(error)}). ${REPEAT_BY_HAND}`,
    );
  }
}

/** After a copy offsite: the list of erased clients is there too, however new the bucket is. */
async function listErasures(): Promise<void> {
  const settings = readOffsiteSettings();
  if (settings) await keepErasureList(db, new S3OffsiteStore(settings), await thisPanel(db));
}

/** Clients erased since the backup are erased again (LGPD, C-30b): the backup does not know about them. */
async function repeatAfterRestore(): Promise<void> {
  const again =
    "Run it again before you start the panel: npm run backup -- repeat-erasures (server: sh deploy/backup.sh repeat-erasures).";
  try {
    const settings = readOffsiteSettings(process.env, { forRestore: true });
    if (!settings) {
      const known = (await saidToBeListed(db)).length;
      if (known > 0)
        throw new Error(
          `there is a list of them in the offsite bucket (this database put ${known} on it), but the BACKUP_S3_* variables are empty`,
        );
      console.log(
        `Erased clients (LGPD): the offsite copy is off, so there is no list to repeat. ${REPEAT_BY_HAND}`,
      );
      return;
    }
    const result = await repeatErasures(db, new S3OffsiteStore(settings), fileStorage(), manual, {
      copyArchive: archiveCopier({ driver }),
    });
    console.log(`Erased clients (LGPD): ${result.listed} on the list, ${result.repeated} erased again.`);
    if (result.openOrders.length > 0)
      console.log(
        `  The backup shows these orders of theirs open: ${result.openOrders.join(", ")}. Close them in the panel as before.`,
      );
    if (result.filesLeft > 0) {
      console.log(`  Files of ${result.filesLeft} erased client(s) could not be removed. ${again}`);
      process.exitCode = 1;
    }
    if (result.problems.length > 0) {
      console.log(
        `Erased clients (LGPD): NOT FINISHED. Do not start the panel yet: docs/RUNBOOK_RESTORE.md, «If something goes wrong», says what to do about each line.`,
      );
      for (const problem of result.problems) console.log(`  - ${problem}.`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.log(
      `Erased clients (LGPD) were NOT erased again: ${error instanceof Error ? error.message : String(error)}. ${again}`,
    );
    process.exitCode = 1;
  }
}

function announceRestore(plan: RestorePlan): void {
  console.log(
    `Restoring ${plan.backup.name} (finished ${plan.backup.finishTime.toISOString()}) from ${plan.store}${plan.at ? `, replaying changes up to ${plan.at.toISOString()}` : ", replaying every archived change"}. The database stops for this.`,
  );
}

/** After the database came back and the migrations ran: the journal check, its entry, the result. */
async function recordRestore(done: {
  backup: string;
  store: string;
  at: Date | null;
  replayedWal: number;
  seconds: number;
  archiveAside: string | null;
  databaseAside: string | null;
  next: string;
}): Promise<void> {
  if (done.databaseAside)
    console.log(
      `The database that was replaced is kept in ${done.databaseAside} on the backup volume; delete it once the restored one is checked.`,
    );
  if (done.archiveAside)
    console.log(
      `This machine's previous WAL archive (of the database that was replaced) is kept in ${done.archiveAside} on the backup volume; delete it once the new backups run.`,
    );
  const { backup, store, at, replayedWal, seconds } = done;
  const chain = await verifyAuditChain(db);
  await recordAuditEvent(db, manual, {
    section: "reports",
    action: "restore",
    entityType: "backup",
    entityId: backup,
    summaryRu: chain.ok
      ? `База восстановлена из бэкапа ${backup}${at ? ` на ${at.toISOString()}` : ""}: журнал цел (${chain.rows} записей), ${seconds} с`
      : `База восстановлена из бэкапа ${backup}, но журнал повреждён на записи ${chain.brokenAt.seq}`,
    diff: {
      after: { backup, store, at: at?.toISOString() ?? null, replayedWal, seconds, chain },
    },
    ...(chain.ok ? {} : { result: "error" as const, errorCode: "AUDIT_CHAIN_BROKEN" }),
  });
  await repeatAfterRestore();
  const counts = await businessRows(db);
  if (chain.ok)
    console.log(
      `Done in ${seconds} s: ${counts.users} person(s), ${counts.orders} order(s); activity journal intact (${chain.rows} entries, newest ${chain.headSeq ?? "none"}).\nNext: ${done.next}`,
    );
  else {
    console.log(
      `Restored, but the activity journal is BROKEN at entry ${chain.brokenAt.seq} (${chain.brokenAt.reason}).`,
    );
    process.exitCode = 1;
  }
}

const db = createDb(url, 1);
try {
  if (command === "now") {
    console.log("Making a base backup (WAL-G next to the database)…");
    const result = await runBaseBackup(db, {
      driver,
      source: "manual",
      attempt: 1,
      alertOnFailure: false,
    });
    console.log(
      `Done: ${describe(result.backup)}\nchecksum ${result.checksum}\nrecorded in backup_runs (${result.runId}).`,
    );
    if (result.offsite.state === "on") {
      console.log(`Copying offsite, encrypted (${result.offsite.host})…`);
      console.log(offsiteLine(await runOffsiteCopy(db, { driver, context: manual })));
      await listErasures();
    } else console.log(OFF_HINT);
  } else if (command === "offsite") {
    console.log(offsiteLine(await runOffsiteCopy(db, { driver, context: manual })));
    await listErasures();
  } else if (command === "verify") {
    const result = await runBackupVerify(db, { driver, context: manual });
    console.log(`Verify ${result.backup ?? "(no base backup)"}: ${result.ok ? "OK" : "FAILED"}`);
    for (const check of result.checks)
      console.log(
        `  ${check.name}: ${check.skipped ? "skipped" : check.ok ? "ok" : "FAILED"}${check.detail ? ` (${check.detail})` : ""}`,
      );
    if (!result.ok) process.exitCode = 1;
  } else if (command === "retention") {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { "dry-run": { type: "boolean" } },
    });
    const dryRun = values["dry-run"] === true;
    const result = await runBackupRetention(db, { driver, context: manual, dryRun });
    const line = (o: StoreOutcome) =>
      `${o.label}: keep ${o.keep.length} backup(s), ${dryRun ? "would delete" : "deleted"} ${o.drop.length} backup(s) and ${o.walFiles} WAL file(s), ${o.files} file(s) in all${o.walSkipped ? ` (${o.walSkipped})` : ""}${o.drop.length > 0 ? `\n  ${dryRun ? "would delete" : "deleted"}: ${o.drop.join(", ")}` : ""}`;
    if (result.state === "skipped") {
      console.log(
        `Retention skipped: ${result.reason}. It deletes only after a passed check today (npm run backup -- verify).`,
      );
      if (!dryRun) process.exitCode = 1;
    } else {
      console.log(
        `Retention${dryRun ? " (dry run, nothing deleted)" : ""}, ${result.verified} passed today's check:`,
      );
      console.log(`  ${line(result.local)}`);
      console.log(result.offsite ? `  ${line(result.offsite)}` : "  offsite copy is off");
    }
  } else if (command === "offsite-restore") {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { key: { type: "string" }, to: { type: "string" }, database: { type: "string" } },
    });
    if (!values.key)
      throw new Error("Give your private age key file: npm run backup -- offsite-restore --key <file>");
    const settings = readOffsiteSettings(process.env, { forRestore: true });
    if (!settings)
      throw new Error("Fill in the BACKUP_S3_* variables in .env first: they say where the offsite copy is");
    const identity = identityLine(keyFileText(readKey(values.key)));
    const root = values.to ? `/backups/${values.to}` : RESTORE_ROOT;
    const store = new S3OffsiteStore(settings);
    console.log(
      `Offsite ${store.label}: databases ${(await offsiteSystems(store)).join(", ") || "none"}. Restoring into ${root} (Docker volume backup-data)…`,
    );
    let shown = 0;
    const result = await restoreFromOffsite({
      driver,
      store,
      identity,
      root,
      systemId: values.database,
      onFile: (_path, index, total) => {
        const percent = Math.floor((index / total) * 10);
        if (percent > shown || index === total) {
          shown = percent;
          console.log(`  ${index}/${total} files`);
        }
      },
    });
    if (settings.recipient !== "" && settings.recipient !== result.publicKey)
      console.log(
        `Note: this key's public key is ${result.publicKey}, BACKUP_AGE_RECIPIENT is ${settings.recipient}.`,
      );
    console.log(
      `Done: database ${result.systemId}, ${result.restored} file(s) decrypted (${size(result.bytes)}), ${result.skipped} already there. Base backups: ${result.backups.join(", ") || "none"}.`,
    );
    for (const check of await checkRestoredBackups(db, driver, root, result.backups)) {
      if (check.recorded === null)
        console.log(
          `  ${check.name}: checksum ${check.checksum} (nothing recorded to compare: new database)`,
        );
      else if (check.recorded === check.checksum)
        console.log(`  ${check.name}: same files as when it was made (checksum matches)`);
      else {
        console.log(`  ${check.name}: CHECKSUM DIFFERS from the one recorded when it was made`);
        process.exitCode = 1;
      }
    }
  } else if (command === "files") {
    const result = await runFilesCopy(db, { driver, context: manual });
    if (result.state === "off")
      console.log(
        result.reason === "offsite"
          ? OFF_HINT
          : "File copy: nothing to copy, the file storage (S3_* variables) is not set up.",
      );
    else
      console.log(
        `File copy OK (${result.location}): ${result.uploaded} file(s) sent now, ${size(result.bytes)} encrypted; ${result.present} already there${result.erased > 0 ? `; ${result.erased} of erased clients deleted` : ""}.`,
      );
  } else if (command === "files-restore") {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { key: { type: "string" }, "to-bucket": { type: "string" }, from: { type: "string" } },
    });
    if (!values.key)
      throw new Error("Give your private age key file: npm run backup -- files-restore --key <file>");
    const settings = readOffsiteSettings(process.env, { forRestore: true });
    if (!settings)
      throw new Error("Fill in the BACKUP_S3_* variables in .env first: they say where the offsite copy is");
    const storage = s3SettingsFromEnv();
    if (!storage)
      throw new Error("Fill in the S3_* variables in .env first: they say where to restore the files");
    const identity = identityLine(keyFileText(readKey(values.key)));
    const store = new S3OffsiteStore(settings);
    const target = storageBucket(storage, values["to-bucket"] ?? storage.bucket);
    console.log(`Restoring files from ${store.label} into ${target.label} (only files missing there)…`);
    // Erased clients (LGPD): their files stay out.
    const { folders: leaveOut, problems } = await foldersToLeaveOut(db, store);
    let shown = 0;
    const result = await restoreFilesFromOffsite({
      driver,
      store,
      target,
      identity,
      from: values.from,
      leaveOut,
      onFile: (_key, index, total) => {
        const percent = Math.floor((index / total) * 10);
        if (percent > shown || index === total) {
          shown = percent;
          console.log(`  ${index}/${total} files`);
        }
      },
    });
    if (settings.recipient !== "" && settings.recipient !== result.publicKey)
      console.log(
        `Note: this key's public key is ${result.publicKey}, BACKUP_AGE_RECIPIENT is ${settings.recipient}.`,
      );
    console.log(
      `Done: files of ${result.from}, ${result.restored} file(s) decrypted (${size(result.bytes)}), ${result.skipped} already there${result.erased > 0 ? `, ${result.erased} left out (clients erased at their request)` : ""}.`,
    );
    const app = values["to-bucket"] === undefined ? fileStorage() : null;
    if (app) {
      // Photos of an erased client whose closed archive was not all offsite: into the archive (C-30c).
      const moved = await eraseClientFiles(db, app, manual, { again: true });
      if (moved.archived > 0)
        console.log(`Erased clients (LGPD): ${moved.archived} photo(s) moved into their closed archive.`);
      if (moved.failed > 0) {
        console.log(
          `Files of ${moved.failed} erased client(s) (LGPD) are not in their place. Run files-restore again before you start the panel.`,
        );
        process.exitCode = 1;
      }
    }
    if (problems.length > 0) {
      for (const problem of problems) console.log(`  - ${problem}: files of theirs may have been restored.`);
      process.exitCode = 1;
    }
  } else if (command === "restore") {
    // The PC (docker compose exec): every step here. The server runs the same steps from
    // deploy/restore.sh, with restore-plan and restore-record below (B-38a-2).
    const plan = await planRestore(process.argv.slice(3));
    // The database restarts: the pool's idle connection dies with it, and the pool opens a new one.
    db.$client.on("error", () => {});
    announceRestore(plan);
    const started = Date.now();
    const { replayedWal, archiveAside, databaseAside } = await driver.restoreDatabase(
      plan.store,
      plan.backup.name,
      plan.at,
      undefined,
      { keepOld: plan.holdsData },
    );
    console.log(
      `Database restored: ${replayedWal} WAL file(s) replayed. Bringing the schema up to this version…`,
    );
    execFileSync(process.execPath, ["scripts/migrate.mts"], { stdio: "inherit" });
    await recordRestore({
      backup: plan.backup.name,
      store: plan.store,
      at: plan.at,
      replayedWal,
      seconds: Math.round((Date.now() - started) / 1000),
      archiveAside,
      databaseAside,
      next: "npm run backup -- files-restore --key <file>, then start the app and the worker (docs/RUNBOOK_RESTORE.md).",
    });
  } else if (command === "restore-plan") {
    // deploy/restore.sh, before it stops the database: the checks, then the plan as @@ lines.
    const plan = await planRestore(process.argv.slice(3));
    announceRestore(plan);
    console.log(`@@backup@@ ${plan.backup.name}`);
    console.log(`@@store@@ ${plan.store}`);
    console.log(`@@target@@ ${plan.at ? recoveryTargetTime(plan.at) : ""}`);
    console.log(`@@at@@ ${plan.at?.toISOString() ?? ""}`);
    console.log(`@@keep@@ ${plan.holdsData ? "1" : ""}`);
  } else if (command === "restore-record") {
    // deploy/restore.sh, after the database came back and the migrations ran.
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: {
        backup: { type: "string" },
        from: { type: "string" },
        at: { type: "string", default: "" },
        replayed: { type: "string", default: "0" },
        seconds: { type: "string", default: "0" },
        "archive-aside": { type: "string", default: "" },
        "database-aside": { type: "string", default: "" },
      },
    });
    if (!values.backup || !values.from) throw new Error("restore-record needs --backup and --from");
    await recordRestore({
      backup: values.backup,
      store: values.from,
      at: values.at ? new Date(values.at) : null,
      replayedWal: Number(values.replayed) || 0,
      seconds: Number(values.seconds) || 0,
      archiveAside: values["archive-aside"] || null,
      databaseAside: values["database-aside"] || null,
      next: "sh deploy/backup.sh files-restore --key - < ~/owner.key, then start the panel (docs/RUNBOOK_RESTORE.md).",
    });
  } else if (command === "repeat-erasures") {
    await repeatAfterRestore();
  } else if (command === "restore-test") {
    const { values } = parseArgs({ args: process.argv.slice(3), options: { from: { type: "string" } } });
    const store = values.from ? `/backups/${values.from}` : undefined;
    console.log(
      `Restoring the newest base backup of ${store ?? driver.prefix} into a scratch database (the live one is only read)…`,
    );
    const result = await runRestoreTest(db, { driver, store, context: manual });
    console.log(
      `Restore test ${result.backup}: ${result.ok ? "OK" : "FAILED"} in ${(result.durationMs / 1000).toFixed(0)} s, ${result.replayedWal} WAL file(s) replayed, copy ${size(result.restored?.bytes ?? 0)}.`,
    );
    for (const check of result.checks)
      console.log(
        `  ${check.name}: ${check.skipped ? "skipped" : check.ok ? "ok" : "FAILED"}${check.detail ? ` (${check.detail})` : ""}`,
      );
    if (!result.ok) process.exitCode = 1;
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
    const settings = readOffsiteSettings();
    if (!settings) console.log(OFF_HINT);
    else {
      const store = new S3OffsiteStore(settings);
      const systemId = await driver.systemIdentifier();
      const remote = await store.list(`pg/${systemId}/`);
      const backups = [...remote.keys()].filter((k) => k.endsWith("_backup_stop_sentinel.json.age")).length;
      console.log(
        `Offsite copy ON: ${store.label}, database ${systemId}: ${remote.size} encrypted file(s), ${backups} complete base backup(s).`,
      );
      const storage = s3SettingsFromEnv();
      if (storage) {
        const files = await store.list(`${OFFSITE_FILES}/${storage.bucket}/`);
        console.log(
          `File copy: ${files.size} file(s) of storage bucket ${storage.bucket} offsite (copied every night at 03:20).`,
        );
      }
    }
  } else {
    console.error(
      "Usage: npm run backup [-- list | status | verify | retention [--dry-run] | offsite | offsite-restore --key <file> [--to <folder>] [--database <id>] | files | files-restore --key <file> [--to-bucket <bucket>] [--from <bucket>] | restore [--from <folder>] [--to-time <time>] [--replace] | repeat-erasures | restore-test [--from <folder>]]",
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Backup ${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
