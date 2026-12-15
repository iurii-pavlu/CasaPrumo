/**
 * Local dev services: PostgreSQL and S3 file storage in Docker (B-01, docker-compose.yml).
 *   npm run db:up     create .env if needed, start both services and wait until they are healthy
 *   npm run db:down   stop them; the data stays in Docker volumes
 * Cross-platform (Windows, macOS, Linux): plain Node, no shell tools. Needs Docker Desktop
 * (or Docker Engine with the compose plugin) running.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const envPath = join(root, ".env");
const examplePath = join(root, ".env.example");

/** Keys of the "Local development" block that `.env` must have for docker-compose.yml. */
const localKeys = [
  "APP_BASE_URL",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_DB",
  "POSTGRES_PORT",
  "DATABASE_URL",
  "APP_DB_USER",
  "APP_DB_PASSWORD",
  "APP_DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "SECRETS_MASTER_KEY",
  "S3_PORT",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_FORCE_PATH_STYLE",
];

const keyPattern = (key: string) => new RegExp(`^${key}=(.*)$`, "m");

function valueOf(text: string, key: string): string | undefined {
  return keyPattern(key).exec(text)?.[1]?.trim();
}

/** Hex only, so the password is safe inside a connection URL. */
const secret = () => randomBytes(24).toString("hex");

/**
 * Creates `.env` from `.env.example` on the first run; in an older `.env` adds the missing
 * local keys. Fills empty passwords with random values and builds DATABASE_URL and
 * S3_ENDPOINT when they are empty. Never changes a value that is already set.
 */
function ensureEnv(): void {
  const example = readFileSync(examplePath, "utf8");
  const created = !existsSync(envPath);
  let text = created ? example : readFileSync(envPath, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const changed: string[] = [];

  const missing = localKeys.filter((key) => valueOf(text, key) === undefined);
  if (missing.length > 0) {
    const lines = missing.map((key) => `${key}=${valueOf(example, key) ?? ""}`);
    text = text.replace(/\s*$/, "") + `${eol}${eol}# Local development (B-01)${eol}${lines.join(eol)}${eol}`;
    changed.push(...missing);
  }

  const fill = (key: string, value: () => string) => {
    if (valueOf(text, key) === "") {
      text = text.replace(keyPattern(key), () => `${key}=${value()}`);
      if (!changed.includes(key)) changed.push(key);
    }
  };
  const get = (key: string) => valueOf(text, key) ?? "";
  fill("POSTGRES_PASSWORD", secret);
  fill("APP_DB_PASSWORD", secret);
  fill("BETTER_AUTH_SECRET", secret);
  // 32 bytes (AES-256): encrypts 2FA secrets and saved tokens. Set once and kept (RUNBOOK_2FA.md).
  fill("SECRETS_MASTER_KEY", () => randomBytes(32).toString("hex"));
  fill("S3_SECRET_ACCESS_KEY", secret);
  fill(
    "DATABASE_URL",
    () =>
      `postgresql://${get("POSTGRES_USER")}:${get("POSTGRES_PASSWORD")}@localhost:${get("POSTGRES_PORT")}/${get("POSTGRES_DB")}`,
  );
  fill(
    "APP_DATABASE_URL",
    () =>
      `postgresql://${encodeURIComponent(get("APP_DB_USER"))}:${encodeURIComponent(get("APP_DB_PASSWORD"))}@localhost:${get("POSTGRES_PORT")}/${get("POSTGRES_DB")}`,
  );
  fill("S3_ENDPOINT", () => `http://localhost:${get("S3_PORT")}`);

  if (created || changed.length > 0) {
    writeFileSync(envPath, text);
    console.log(
      created
        ? "Created .env from .env.example with new random local passwords."
        : `Updated .env: ${changed.join(", ")}.`,
    );
  }
}

/** Runs `docker <args>` with its output in this terminal; returns the exit code. */
function docker(args: string[], quiet = false): number {
  const result = spawnSync("docker", args, { cwd: root, stdio: quiet ? "ignore" : "inherit" });
  if (result.error) return 1;
  return result.status ?? 1;
}

function requireDocker(): void {
  if (docker(["info"], true) !== 0) {
    console.error(
      "Docker is not running or not installed.\n" +
        "Windows: start Docker Desktop and wait until it shows «Engine running», then try again.\n" +
        "Install it from https://www.docker.com/products/docker-desktop/ (README → Local database).",
    );
    process.exit(1);
  }
}

const command = process.argv[2];

if (command === "up") {
  requireDocker();
  ensureEnv();
  const code = docker(["compose", "up", "--detach", "--wait", "--wait-timeout", "180"]);
  if (code !== 0) {
    console.error("\nThe services did not start. Logs: docker compose logs");
    process.exit(code);
  }
  const env = readFileSync(envPath, "utf8");
  const get = (key: string) => valueOf(env, key) ?? "";
  console.log(
    "\nRunning:\n" +
      `  PostgreSQL    localhost:${get("POSTGRES_PORT")}, database ${get("POSTGRES_DB")} (DATABASE_URL in .env)\n` +
      "                run `npm run db:migrate` to build the tables and the app's login (APP_DATABASE_URL)\n" +
      `  File storage  ${get("S3_ENDPOINT")}, bucket ${get("S3_BUCKET")} (S3_* in .env)\n` +
      "Stop with npm run db:down; the data is kept.",
  );
} else if (command === "down") {
  requireDocker();
  if (!existsSync(envPath)) {
    console.log("No .env yet, so nothing was started here (npm run db:up creates it).");
    process.exit(0);
  }
  process.exit(docker(["compose", "down"]));
} else {
  console.error("Usage: node scripts/db.mts up|down");
  process.exit(1);
}
