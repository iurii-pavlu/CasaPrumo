/**
 * Entry of the worker process: `npm run worker` (scripts/worker.mts loads this file).
 *   npm run worker                  runs the scheduled jobs until Ctrl+C
 *   npm run worker -- sample_noop   also queues one run of each named job now
 */
import { existsSync } from "node:fs";
import { readTelegramEnv, runTelegramPolling } from "@/server/telegram";
import { runUpdaterRequests } from "@/server/updater/requests-loop";
import { jobs } from "./registry";
import { JOBS_TIME_ZONE } from "./types";
import { startWorker } from "./worker";

if (!process.env.DATABASE_URL && existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Run `npm run db:up` once: it creates .env with it.");
  process.exit(1);
}

// A malformed TELEGRAM_BOT_TOKEN stops start-up (B-30) instead of running silently on the mock.
try {
  readTelegramEnv();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const requested = process.argv.slice(2);
const unknown = requested.filter((name) => !jobs.some((job) => job.name === name));
if (unknown.length > 0) {
  console.error(`Unknown job: ${unknown.join(", ")}. Jobs: ${jobs.map((job) => job.name).join(", ")}`);
  process.exit(1);
}

let worker: Awaited<ReturnType<typeof startWorker>>;
try {
  worker = await startWorker({ url });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    message.includes("not installed") || message.includes("requires migrations")
      ? "The job tables are missing or out of date: run `npm run db:migrate` first."
      : `Worker did not start: ${message}`,
  );
  process.exit(1);
}

console.log(`Worker started (schedules in ${JOBS_TIME_ZONE}). Ctrl+C stops it.`);
for (const job of jobs) {
  console.log(`  ${job.name}${job.schedule ? ` [${job.schedule}]` : ""}: ${job.description}`);
}
for (const name of requested) {
  await worker.boss.send(name, {});
  console.log(`Queued ${name} now; see the job_runs table.`);
}

// B-31: the bot reads what people send it (/start links a chat) by long polling, next to the jobs.
const stopPolling = new AbortController();
const polling = runTelegramPolling(worker.db, { signal: stopPolling.signal }).catch((error) => {
  console.error(
    JSON.stringify({ level: "error", msg: "telegram polling stopped", reason: (error as Error)?.name }),
  );
});

// B-43b: the owner's update commands go to the updater agent within seconds.
const updaterRequests = runUpdaterRequests(worker.db, { signal: stopPolling.signal }).catch((error) => {
  console.error(
    JSON.stringify({ level: "error", msg: "updater requests stopped", reason: (error as Error)?.name }),
  );
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: finishing running jobs, then stopping…`);
  try {
    stopPolling.abort();
    await polling;
    await updaterRequests;
    await worker.stop();
  } finally {
    process.exit(0);
  }
}
// Ctrl+C on Windows and Linux; SIGTERM from Docker on the server.
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
