/**
 * WAL-G and age inside the `postgres` service of docker-compose.yml, reached with
 * `docker compose exec` (B-36a, B-36b). This is how the worker on the owner's PC (Windows, macOS
 * or Linux, Docker Desktop) makes, lists and encrypts backups. On the server (B-38a-2) the same
 * commands go to the backup agent instead (`shell`, `AgentShell`; docs/adr/0014-server-backups.md),
 * because the worker there has no Docker socket; `localBackupDriver()` picks the way from the
 * environment. Every command is an argument list; the few `sh -c` scripts are fixed text and get
 * their values only as positional arguments, after checking them. Everything runs as the
 * container's `postgres` user, which owns the backup volume.
 */
import { execFile, spawn } from "node:child_process";
import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AgentShell, type CommandShell, type ShellProcess } from "./agent-shell";
import { AGE_IDENTITY, AGE_RECIPIENT } from "./age";
import {
  BASE_BACKUP_FOLDER,
  BASE_BACKUP_NAME,
  isBackupFilePath,
  parseBackupList,
  userDataArgument,
} from "./walg";
import type {
  BackupDriver,
  BackupUserData,
  BaseBackup,
  DecryptSession,
  FilesCryptoDriver,
  LocalFile,
  OffsiteDriver,
  RestoreSession,
  RestoreSnapshotOptions,
  RestoreTestDriver,
  RetentionDriver,
} from "./types";

export interface DockerComposeDriverOptions {
  /** Folder with docker-compose.yml; defaults to the current folder (npm scripts run from the repo). */
  cwd?: string;
  /** Compose service of the database. */
  service?: string;
  /** PGDATA inside the container (official postgres:17 image). */
  dataDir?: string;
  /** `WALG_FILE_PREFIX` inside the container (docker-compose.yml). */
  prefix?: string;
  /**
   * Where the commands run instead of `docker compose exec`: the server's backup agent. Without
   * Docker, replacing the database (`restoreDatabase`) is refused; the server's runbook does it.
   */
  shell?: CommandShell;
}

/**
 * The driver for this machine: the backup agent when `BACKUP_AGENT_SOCKET` names its socket (the
 * worker in deploy/compose.yml), else `docker compose exec` (the PC).
 */
export function localBackupDriver(
  env: Record<string, string | undefined> = process.env,
): DockerComposeDriver {
  const socket = env.BACKUP_AGENT_SOCKET?.trim();
  return new DockerComposeDriver(socket ? { shell: new AgentShell(socket) } : {});
}

/** `recovery_target_time` for an instant: UTC with a numeric offset, e.g. `2026-12-21 00:11:34.000+00`. */
export function recoveryTargetTime(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", "+00");
}

/** Longest output kept from a failed command, for the error and `backup_runs.error`. */
const MAX_DETAIL = 600;
/** Most output a command may print (as `maxBuffer` for `docker compose exec`). */
const MAX_OUTPUT = 16 * 1024 * 1024;

export class DockerComposeDriver
  implements BackupDriver, OffsiteDriver, RetentionDriver, FilesCryptoDriver, RestoreTestDriver
{
  readonly target = "local";
  private readonly cwd: string;
  private readonly service: string;
  private readonly dataDir: string;
  private readonly shell: CommandShell | null;
  readonly prefix: string;
  readonly baseBackupRoot: string;

  constructor(options: DockerComposeDriverOptions = {}) {
    this.cwd = options.cwd ?? process.cwd();
    this.service = options.service ?? "postgres";
    this.dataDir = options.dataDir ?? "/var/lib/postgresql/data";
    this.prefix = options.prefix ?? "/backups/pg";
    this.baseBackupRoot = `${this.prefix}/${BASE_BACKUP_FOLDER}`;
    this.shell = options.shell ?? null;
  }

  async pushBase(userData: BackupUserData, signal?: AbortSignal): Promise<void> {
    await this.exec(
      ["wal-g", "backup-push", this.dataDir, "--add-user-data", userDataArgument(userData)],
      signal,
    );
  }

  async listBase(signal?: AbortSignal): Promise<BaseBackup[]> {
    return parseBackupList(await this.exec(["wal-g", "backup-list", "--json", "--detail"], signal));
  }

  async remove(paths: readonly string[], backups: readonly string[], signal?: AbortSignal): Promise<void> {
    if (paths.length === 0 && backups.length === 0) return;
    for (const path of paths) if (!isBackupFilePath(path)) throw new Error(`Not a backup file: ${path}`);
    for (const name of backups)
      if (!BASE_BACKUP_NAME.test(name)) throw new Error(`Not a base backup name: ${name}`);
    // Paths go in through stdin, NUL-separated, so no list is ever too long for one command; rm
    // takes them in order. Then each dropped backup's folder goes, only if nothing is left in it.
    await this.execWithInput(
      [
        "sh",
        "-c",
        'set -e; cd "$1"; shift; xargs -0 -r rm -f --; for b in "$@"; do if [ -d "basebackups_005/$b" ]; then find "basebackups_005/$b" -depth -type d -empty -delete; fi; done',
        "sh",
        this.prefix,
        ...backups,
      ],
      paths.map((p) => `${p}\0`).join(""),
      signal,
    );
  }

  async manifest(name: string, signal?: AbortSignal): Promise<string[]> {
    return this.manifestAt(this.prefix, name, signal);
  }

  async manifestAt(root: string, name: string, signal?: AbortSignal): Promise<string[]> {
    if (!BASE_BACKUP_NAME.test(name)) throw new Error(`Not a base backup name: ${name}`);
    const folder = `${checkedRoot(root)}/${BASE_BACKUP_FOLDER}`;
    const stdout = await this.exec(
      [
        "find",
        `${folder}/${name}`,
        `${folder}/${name}_backup_stop_sentinel.json`,
        "-type",
        "f",
        "-exec",
        "sha256sum",
        "{}",
        "+",
      ],
      signal,
    );
    return stdout.split("\n").filter((line) => line.trim() !== "");
  }

  async listBaseAt(store: string, signal?: AbortSignal): Promise<BaseBackup[]> {
    return parseBackupList(
      await this.exec(
        [
          "sh",
          "-c",
          'WALG_FILE_PREFIX="$1" exec wal-g backup-list --json --detail',
          "sh",
          checkedRoot(store),
        ],
        signal,
      ),
    );
  }

  /**
   * The restore test (B-37a). A fixed script, values only as positional arguments: a scratch
   * folder in the container (not on the data or backup volume), `wal-g backup-fetch`, then
   * PostgreSQL starts there in archive recovery with `wal-g wal-fetch` as `restore_command`, on
   * port 5499 and a socket in the folder (nothing listens on the network), WAL archiving off (the
   * copy never writes to the store), no hot standby, so it takes a connection only once every
   * archived WAL file is replayed and it is promoted. The snapshot query's single line of output is printed between markers;
   * the trap stops the copy and deletes the folder whatever happens (also on a stop signal). The
   * count of WAL files replayed comes from the copy's log.
   *
   * Before anything is fetched: a copy left by a run that was killed is stopped and deleted, a
   * copy still running (another test) refuses this one, and the folder's disk must have
   * `minFreeBytes` free, so the test never fills the disk the live database writes to.
   */
  async restoreSnapshot(
    store: string,
    backup: string,
    snapshotSql: string,
    signal?: AbortSignal,
    options: RestoreSnapshotOptions = {},
  ): Promise<{ output: string; replayedWal: number }> {
    if (!BASE_BACKUP_NAME.test(backup)) throw new Error(`Not a base backup name: ${backup}`);
    const needKb = Math.ceil(Math.max(0, options.minFreeBytes ?? 0) / 1024);
    if (!Number.isSafeInteger(needKb)) throw new Error("Bad free space figure");
    const script = [
      "set -eu",
      'store="$1"; backup="$2"; sql="$3"; need_kb="$4"',
      // A copy of an earlier run: one still running and younger than the job's 2-hour limit is
      // another test; anything else was left by a run that was killed, and is stopped and deleted.
      "for old in /var/lib/postgresql/casa-prumo-restore-test.*; do",
      '  [ -d "$old" ] || continue',
      '  if [ -f "$old/data/postmaster.pid" ] && pg_ctl -D "$old/data" status >/dev/null 2>&1; then',
      '    if [ -z "$(find "$old" -maxdepth 0 -mmin +180)" ]; then echo "another restore test is running" >&2; exit 1; fi',
      '    pg_ctl -D "$old/data" -m immediate stop >/dev/null 2>&1 || true',
      "  fi",
      '  rm -rf "$old"',
      "done",
      "d=$(mktemp -d /var/lib/postgresql/casa-prumo-restore-test.XXXXXX)",
      `trap 'pg_ctl -D "$d/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$d"' EXIT`,
      "trap 'exit 1' HUP INT TERM",
      `free_kb=$(df -Pk "$d" | awk 'NR==2 {print $4}')`,
      'if [ "$free_kb" -lt "$need_kb" ]; then echo "not enough disk space for the restore test: $((free_kb / 1024)) MB free, $((need_kb / 1024)) MB needed" >&2; exit 1; fi',
      'export WALG_FILE_PREFIX="$store"',
      'mkdir -m 700 "$d/data"',
      'wal-g backup-fetch "$d/data" "$backup" >"$d/fetch.log" 2>&1 || { tail -n 20 "$d/fetch.log" >&2; exit 1; }',
      'touch "$d/data/recovery.signal"',
      `printf "restore_command = 'wal-g wal-fetch %%f %%p'\\nrecovery_target_timeline = 'latest'\\n" >> "$d/data/postgresql.auto.conf"`,
      'if ! pg_ctl -D "$d/data" -l "$d/pg.log" -w -t 3000 -o "-c port=5499 -c listen_addresses= -c unix_socket_directories=$d -c archive_mode=off -c hot_standby=off -c shared_buffers=32MB" start >/dev/null; then tail -n 20 "$d/pg.log" >&2; exit 1; fi',
      // Without hot standby the copy refuses connections until every WAL file is replayed and it is promoted.
      'i=0; until psql -X -h "$d" -p 5499 -Atc "select 1" >/dev/null 2>&1; do if ! pg_ctl -D "$d/data" status >/dev/null 2>&1; then tail -n 20 "$d/pg.log" >&2; exit 1; fi; i=$((i + 1)); if [ "$i" -gt 3000 ]; then echo "recovery did not finish in 50 minutes" >&2; exit 1; fi; sleep 1; done',
      'echo "@@snapshot@@"',
      'psql -X -v ON_ERROR_STOP=1 -h "$d" -p 5499 -At -c "$sql"',
      'echo "@@replayed@@ $(grep -c "restored log file" "$d/pg.log" || true)"',
    ].join("\n");
    const stdout = await this.exec(
      ["sh", "-c", script, "sh", checkedRoot(store), backup, snapshotSql, String(needKb)],
      signal,
    );
    const output = /@@snapshot@@\n([^\n]*)\n/.exec(stdout)?.[1];
    if (!output) throw new Error("The restored database printed no snapshot");
    const replayed = Number(/@@replayed@@ (\d+)/.exec(stdout)?.[1] ?? 0);
    return { output, replayedWal: replayed };
  }

  /**
   * Replaces this machine's database with a base backup of `store` (B-37b, docs/RUNBOOK_RESTORE.md):
   * the database container is stopped; a one-off container of the same image, on the same
   * volumes, empties the data folder, runs `wal-g backup-fetch` and sets archive recovery from
   * `store` (to its end, or to `targetTime`); the container starts again, replays the WAL and is
   * promoted. The settings for the recovery are then removed again, and the owner login gets the
   * password of this machine's `.env` (the backup holds the old one). This machine's own WAL
   * archive, which belongs to the database being replaced, is moved aside first (not deleted), so
   * the offsite copy never mixes the two. With `keepOld` (the database being replaced holds
   * people or orders) its data folder is moved to `/backups/database-before-restore-<time>`
   * instead of being deleted, and the restore is refused before anything changes when the backup
   * volume has no room for it. Values reach the scripts only as positional arguments.
   * Resolves with the number of WAL files replayed and the folders the old archive and the old
   * database went to.
   */
  async restoreDatabase(
    store: string,
    backup: string,
    targetTime: Date | null,
    signal?: AbortSignal,
    options: { keepOld?: boolean } = {},
  ): Promise<{ replayedWal: number; archiveAside: string | null; databaseAside: string | null }> {
    if (!BASE_BACKUP_NAME.test(backup)) throw new Error(`Not a base backup name: ${backup}`);
    if (this.shell)
      throw new Error(
        "This machine has no Docker for the worker: replace the database as docs/RUNBOOK_RESTORE.md says for the server",
      );
    // PostgreSQL refuses "…Z" in recovery_target_time (it reads Z as a zone abbreviation): UTC as "+00".
    const target = targetTime ? recoveryTargetTime(targetTime) : "";
    await this.docker(["compose", "stop", this.service], ["docker", "compose stop"], signal);
    const fetch = [
      "set -eu",
      'data="$1"; store="$2"; backup="$3"; target="$4"; own="$5"; keep="$6"',
      "stamp=$(date -u +%Y%m%d%H%M%S)",
      // A database that holds the business's data is kept, never deleted: checked before anything moves.
      'if [ "$keep" = 1 ]; then',
      `  need=$(du -sk "$data" | awk '{print $1}'); free=$(df -Pk /backups | awk 'NR==2 {print $4}')`,
      '  if [ "$free" -le "$need" ]; then echo "not enough space on the backup volume to keep the database being replaced: $((free / 1024)) MB free, $((need / 1024)) MB needed" >&2; exit 1; fi',
      "fi",
      // This machine's own WAL archive belongs to the database being replaced (on a new server, the
      // empty one `db:up` made): kept aside, never mixed with the restored database's archive.
      'if [ "$store" != "$own" ] && [ -n "$(ls -A "$own" 2>/dev/null)" ]; then aside="$own-before-restore-$stamp"; mv "$own" "$aside"; mkdir -p "$own"; echo "@@aside@@ $aside"; fi',
      'if [ "$keep" = 1 ]; then',
      '  old="/backups/database-before-restore-$stamp"; mkdir -m 700 "$old"',
      '  for f in "$data"/* "$data"/.[!.]*; do [ -e "$f" ] || continue; mv "$f" "$old/"; done',
      '  echo "@@kept@@ $old"',
      "else",
      '  find "$data" -mindepth 1 -delete',
      "fi",
      'WALG_FILE_PREFIX="$store" wal-g backup-fetch "$data" "$backup"',
      'touch "$data/recovery.signal"',
      `printf "restore_command = 'WALG_FILE_PREFIX=%s wal-g wal-fetch %%f %%p'\\nrecovery_target_timeline = 'latest'\\n" "$store" >> "$data/postgresql.auto.conf"`,
      `if [ -n "$target" ]; then printf "recovery_target_time = '%s'\\nrecovery_target_action = 'promote'\\n" "$target" >> "$data/postgresql.auto.conf"; fi`,
      'chmod 700 "$data"',
    ].join("\n");
    let fetched = "";
    try {
      fetched = await this.docker(
        [
          "compose",
          "run",
          "--rm",
          "--no-deps",
          "-T",
          "--user",
          "postgres",
          "--entrypoint",
          "sh",
          this.service,
          "-c",
          fetch,
          "sh",
          this.dataDir,
          checkedRoot(store),
          backup,
          target,
          checkedRoot(this.prefix),
          options.keepOld ? "1" : "",
        ],
        ["wal-g", "backup-fetch"],
        signal,
      );
    } finally {
      // Whatever happened, the database container runs again (on a failed fetch it may refuse to start: the runbook says what next).
      await this.docker(["compose", "up", "-d", this.service], ["docker", "compose up"], signal);
    }
    // Recovery: the server answers read-only while it replays, and leaves recovery once promoted.
    const wait = [
      'i=0; until [ "$(psql -X -Atc "select pg_is_in_recovery()" 2>/dev/null)" = "f" ]; do i=$((i + 1)); if [ "$i" -gt 3000 ]; then echo "recovery did not finish in 50 minutes" >&2; exit 1; fi; sleep 1; done',
      "psql -X -v ON_ERROR_STOP=1 -q -c 'alter system reset restore_command' -c 'alter system reset recovery_target_timeline' -c 'alter system reset recovery_target_time' -c 'alter system reset recovery_target_action' -c 'select pg_reload_conf()' > /dev/null",
      `printf "alter role :\\"u\\" password :'pw';\\n" | psql -X -v ON_ERROR_STOP=1 -q -v u="$POSTGRES_USER" -v pw="$POSTGRES_PASSWORD" -d postgres`,
    ].join("\n");
    await this.waitHealthy(signal);
    await this.exec(["sh", "-c", wait], signal);
    const logs = await this.docker(
      ["compose", "logs", "--no-log-prefix", "--since", "2h", this.service],
      ["docker", "compose logs"],
      signal,
    );
    return {
      replayedWal: (logs.match(/restored log file/g) ?? []).length,
      archiveAside: /@@aside@@ (\S+)/.exec(fetched)?.[1] ?? null,
      databaseAside: /@@kept@@ (\S+)/.exec(fetched)?.[1] ?? null,
    };
  }

  /** Waits until the database container runs and its PostgreSQL takes connections (up to 50 minutes). */
  private async waitHealthy(signal?: AbortSignal): Promise<void> {
    let down = 0;
    for (let i = 0; i < 1500; i += 1) {
      try {
        await this.exec(["pg_isready", "-q"], signal);
        return;
      } catch (error) {
        if (signal?.aborted) throw error;
        // A container that keeps stopping (PostgreSQL refused to start, e.g. the recovery target
        // cannot be reached) never comes up: say why at once instead of waiting 50 minutes.
        const state = await this.docker(
          ["compose", "ps", "-a", "--format", "{{.State}}", this.service],
          ["docker", "compose ps"],
          signal,
        ).catch(() => "");
        down = /restarting|exited|dead/.test(state) ? down + 1 : 0;
        if (down >= 5) {
          const logs = await this.docker(
            ["compose", "logs", "--no-log-prefix", "--tail", "15", this.service],
            ["docker", "compose logs"],
            signal,
          ).catch(() => "");
          const fatal = logs
            .split("\n")
            .filter((line) => /FATAL|PANIC|ERROR/.test(line))
            .slice(-3)
            .join(" | ")
            .slice(0, MAX_DETAIL);
          throw new Error(
            `The database does not start after the restore${fatal ? `: ${fatal}` : ""}. See \`docker compose logs postgres\`.`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    throw new Error("The database did not start after the restore: see `docker compose logs postgres`");
  }

  async systemIdentifier(signal?: AbortSignal): Promise<string> {
    const out = await this.exec(["pg_controldata", "-D", this.dataDir], signal);
    const match = /^Database system identifier:\s+(\d{1,20})\s*$/m.exec(out);
    if (!match) throw new Error("pg_controldata printed no database system identifier");
    return match[1];
  }

  async listFiles(root: string, signal?: AbortSignal): Promise<LocalFile[]> {
    const folder = checkedRoot(root);
    // `stat -c '%s %n'` prints "<bytes> <path>"; a missing folder is an empty list.
    const out = await this.exec(
      ["sh", "-c", 'if [ -d "$1" ]; then find "$1" -type f -exec stat -c "%s %n" {} +; fi', "sh", folder],
      signal,
    );
    const files: LocalFile[] = [];
    for (const line of out.split("\n")) {
      const match = /^(\d+) (.+)$/.exec(line.trim());
      if (!match || !match[2].startsWith(`${folder}/`)) continue;
      files.push({ path: match[2].slice(folder.length + 1), size: Number(match[1]) });
    }
    return files;
  }

  encrypt(path: string, recipient: string, signal?: AbortSignal): Readable {
    if (!isBackupFilePath(path)) throw new Error(`Not a backup file: ${path}`);
    if (!AGE_RECIPIENT.test(recipient)) throw new Error("Not an age public key");
    return this.ageStream(["age", "-r", recipient, "--", `${this.prefix}/${path}`], "age", null, signal);
  }

  encryptStream(input: Readable, recipient: string, signal?: AbortSignal): Readable {
    if (!AGE_RECIPIENT.test(recipient)) throw new Error("Not an age public key");
    return this.ageStream(["age", "-r", recipient], "age", input, signal);
  }

  async openDecrypt(identity: string, signal?: AbortSignal): Promise<DecryptSession> {
    const { publicKey, folder } = await this.prepareKey(identity, signal);
    const keyFile = `${folder}/key`;
    return {
      publicKey,
      decrypt: (ciphertext, decryptSignal) =>
        this.ageStream(["age", "-d", "-i", keyFile], "age -d", ciphertext, decryptSignal),
      close: async () => {
        await this.exec(["rm", "-rf", folder]);
      },
    };
  }

  /**
   * stdout of an age command run in the container, with `input` (or nothing) as its stdin. The
   * stream ends only after age exits cleanly, so a failed run can never look like a complete file
   * to the upload; a failed `input` fails it too.
   */
  private ageStream(
    command: string[],
    label: string,
    input: Readable | null,
    signal?: AbortSignal,
  ): Readable {
    const child = this.spawn(command, signal);
    const exited = exitOf(child, label);
    const out = new Transform({
      transform(chunk, _encoding, done) {
        done(null, chunk);
      },
      flush(done) {
        exited.then(() => done(), done);
      },
    });
    child.stdout.pipe(out);
    exited.catch((error: Error) => out.destroy(error));
    if (input) {
      // A failed download must not end age's input cleanly (that would encrypt a cut file).
      let inputFailed: Error | null = null;
      input.once("error", (error: Error) => {
        inputFailed = error;
      });
      pipeline(input, child.stdin).catch((error: Error) => {
        if (inputFailed) {
          out.destroy(inputFailed);
          if (child.exitCode === null && child.signalCode === null) child.kill();
          return;
        }
        // age stopped reading (a wrong key, a damaged file): its exit says why, not the broken
        // pipe, so "no identity matched" reaches the restore; an exit 0 here is still a failure.
        exited.then(
          () => out.destroy(error),
          () => undefined,
        );
      });
    } else child.stdin.end();
    // A failed upload drops the stream early: stop `docker compose exec` too, or it would wait
    // forever on a full pipe (one stuck process per failed upload).
    out.once("close", () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      if (input && !input.destroyed) input.destroy();
    });
    return out;
  }

  /**
   * Puts the private key into a fresh folder of the container's memory-only /dev/shm that only
   * the postgres user can read, and returns its public key and the folder (remove it after).
   */
  private async prepareKey(
    identity: string,
    signal?: AbortSignal,
  ): Promise<{ publicKey: string; folder: string }> {
    if (!AGE_IDENTITY.test(identity)) throw new Error("Not an age private key");
    // The key goes in through stdin, never as an argument.
    const out = await this.execWithInput(
      [
        "sh",
        "-c",
        // If anything fails before the folder is handed back, the key is removed here: a mistyped
        // key passes our pattern check but not age-keygen's checksum, and must not stay behind.
        'set -e; umask 077; d=$(mktemp -d /dev/shm/casa-prumo-restore.XXXXXX); trap \'rm -rf "$d"\' EXIT; cat > "$d/key"; age-keygen -y "$d/key"; echo "$d"; trap - EXIT',
      ],
      `${identity}\n`,
      signal,
    ).catch((error: unknown) => {
      // age-keygen's own message is not passed on: a parse error could quote part of the key.
      if (error instanceof Error && error.message.startsWith("sh failed:"))
        throw new Error(
          "The key file holds no valid age private key: copy the whole AGE-SECRET-KEY-1… line again",
        );
      throw error;
    });
    const [publicKey, folder] = out.trim().split(/\r?\n/);
    const folderOk = /^\/dev\/shm\/casa-prumo-restore\.[A-Za-z0-9]+$/.test(folder ?? "");
    if (!AGE_RECIPIENT.test(publicKey ?? "") || !folderOk) {
      if (folderOk) await this.exec(["rm", "-rf", folder]).catch(() => undefined);
      throw new Error("Could not prepare the key for the restore");
    }
    return { publicKey, folder };
  }

  async openRestore(identity: string, signal?: AbortSignal): Promise<RestoreSession> {
    const { publicKey, folder } = await this.prepareKey(identity, signal);
    const keyFile = `${folder}/key`;
    return {
      publicKey,
      write: async (root, path, ciphertext, writeSignal) => {
        if (!isBackupFilePath(path)) throw new Error(`Not a backup file: ${path}`);
        const target = `${checkedRoot(root)}/${path}`;
        const child = this.spawn(
          [
            "sh",
            "-c",
            'set -e; umask 077; mkdir -p "$(dirname "$2")"; age -d -i "$1" -o "$2.part"; mv "$2.part" "$2"',
            "sh",
            keyFile,
            target,
          ],
          writeSignal,
        );
        child.stdout.resume();
        const exited = exitOf(child, "age -d");
        const [piped, exit] = await Promise.allSettled([pipeline(ciphertext, child.stdin), exited]);
        // age's own error explains more than the broken pipe it causes.
        if (exit.status === "rejected") throw exit.reason;
        if (piped.status === "rejected") throw piped.reason;
      },
      close: async () => {
        await this.exec(["rm", "-rf", folder]);
      },
    };
  }

  /**
   * `docker compose exec -T --user postgres <service> <command…>` (or the agent) with stdin,
   * stdout and stderr as pipes.
   */
  private spawn(command: string[], signal?: AbortSignal): ShellProcess {
    if (this.shell) return this.shell.spawn(command, signal);
    return spawn("docker", this.execArgs(command), {
      cwd: this.cwd,
      signal,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  private execArgs(command: string[]): string[] {
    return ["compose", "exec", "-T", "--user", "postgres", this.service, ...command];
  }

  /** Like `exec`, with `input` written to the command's stdin. */
  private async execWithInput(command: string[], input: string, signal?: AbortSignal): Promise<string> {
    const child = this.spawn(command, signal);
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stdin.end(input);
    await exitOf(child, command[0]);
    return stdout;
  }

  /** `docker compose exec -T --user postgres <service> <command…>` (or the agent); resolves with stdout. */
  private async exec(command: string[], signal?: AbortSignal): Promise<string> {
    if (!this.shell) return this.docker(this.execArgs(command), command, signal);
    const child = this.shell.spawn(command, signal);
    child.stdin.end();
    let stdout = "";
    let tooLong = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length + chunk.length > MAX_OUTPUT) tooLong = true;
      else stdout += chunk;
    });
    await exitOf(child, `${command[0]} ${command[1] ?? ""}`.trim());
    if (tooLong) throw new Error(`${command[0]} printed more than ${MAX_OUTPUT} bytes`);
    return stdout;
  }

  /** `docker <args…>`; resolves with stdout. `label` names the command in an error. */
  private docker(args: string[], label: string[], signal?: AbortSignal): Promise<string> {
    const command = label;
    return new Promise((resolve, reject) => {
      execFile(
        "docker",
        args,
        { cwd: this.cwd, signal, maxBuffer: MAX_OUTPUT, windowsHide: true },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT")
            return reject(
              new Error("Docker is not installed or not on PATH: backups need Docker Desktop running"),
            );
          if (code === "ABORT_ERR" || error.name === "AbortError")
            return reject(new Error(`${command[0]} ${command[1]} was stopped (timeout or worker stop)`));
          reject(
            new Error(
              `${command[0]} ${command[1]} failed: ${failureReason(stderr || stdout || error.message)}`,
            ),
          );
        },
      );
    });
  }
}

/** A folder of the backup volume: `/backups/<name>`, plain names only. */
function checkedRoot(root: string): string {
  if (!/^\/backups\/[a-z0-9][a-z0-9-]{0,39}$/.test(root)) throw new Error(`Not a backup folder: ${root}`);
  return root;
}

/** Resolves when the spawned command exits with 0; rejects with its stderr otherwise. */
function exitOf(child: ShellProcess, label: string): Promise<void> {
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    if (stderr.length < 8192) stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        reject(new Error("Docker is not installed or not on PATH: backups need Docker Desktop running"));
      else if (error.name === "AbortError")
        reject(new Error(`${label} was stopped (timeout or worker stop)`));
      else reject(error);
    });
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} failed: ${failureReason(stderr || `exit code ${code}`)}`));
    });
  });
}

/**
 * The reason of a failed command, on one line: WAL-G's last `ERROR:` line without its timestamp
 * when there is one, else the last lines of the output.
 */
export function failureReason(text: string): string {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "");
  const errors = lines.filter((line) => /^(ERROR|FATAL|PANIC):/.test(line.trim()));
  const picked = errors.length > 0 ? [errors[errors.length - 1]] : lines.slice(-3);
  const flat = picked
    .map((line) => line.trim().replace(/^(ERROR|FATAL|PANIC): \d{4}\/\d{2}\/\d{2} [\d:.]+ /, "$1: "))
    .join(" | ");
  return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL - 1)}…` : flat || "no output";
}
