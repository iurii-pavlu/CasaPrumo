/**
 * WAL-G inside the `postgres` service of docker-compose.yml, reached with `docker compose exec`
 * (B-36a). This is how the worker on the owner's PC (Windows, macOS or Linux, Docker Desktop)
 * makes and lists backups; the server's way is chosen at B-38a. Every command is passed as an
 * argument list, never through a shell, and runs as the `postgres` user of the container.
 */
import { execFile } from "node:child_process";
import { BASE_BACKUP_FOLDER, BASE_BACKUP_NAME, parseBackupList, userDataArgument } from "./walg";
import type { BackupDriver, BackupUserData, BaseBackup } from "./types";

export interface DockerComposeDriverOptions {
  /** Folder with docker-compose.yml; defaults to the current folder (npm scripts run from the repo). */
  cwd?: string;
  /** Compose service of the database. */
  service?: string;
  /** PGDATA inside the container (official postgres:17 image). */
  dataDir?: string;
  /** `WALG_FILE_PREFIX` inside the container (docker-compose.yml). */
  prefix?: string;
}

/** Longest output kept from a failed command, for the error and `backup_runs.error`. */
const MAX_DETAIL = 600;

export class DockerComposeDriver implements BackupDriver {
  readonly target = "local";
  private readonly cwd: string;
  private readonly service: string;
  private readonly dataDir: string;
  readonly prefix: string;
  readonly baseBackupRoot: string;

  constructor(options: DockerComposeDriverOptions = {}) {
    this.cwd = options.cwd ?? process.cwd();
    this.service = options.service ?? "postgres";
    this.dataDir = options.dataDir ?? "/var/lib/postgresql/data";
    this.prefix = options.prefix ?? "/backups/pg";
    this.baseBackupRoot = `${this.prefix}/${BASE_BACKUP_FOLDER}`;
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

  async manifest(name: string, signal?: AbortSignal): Promise<string[]> {
    if (!BASE_BACKUP_NAME.test(name)) throw new Error(`Not a base backup name: ${name}`);
    const folder = this.baseBackupRoot;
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

  /** `docker compose exec -T --user postgres <service> <command…>`; resolves with stdout. */
  private exec(command: string[], signal?: AbortSignal): Promise<string> {
    const args = ["compose", "exec", "-T", "--user", "postgres", this.service, ...command];
    return new Promise((resolve, reject) => {
      execFile(
        "docker",
        args,
        { cwd: this.cwd, signal, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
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
