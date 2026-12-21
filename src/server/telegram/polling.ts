/**
 * Long polling (B-31, docs/BACKEND.md §16.2): the worker asks Telegram for the
 * messages people send to the bot and hands each one to
 * `processTelegramUpdate`, which links a chat from `/start <code>`. No public
 * address is needed, so the bot works on the owner's PC and on the server
 * alike.
 *
 * - The bot in use is looked up again every minute (`resolveTelegramClient`):
 *   a token saved in Settings, or set in `.env` and the worker restarted,
 *   starts the polling; with no token (the mock) nothing is read.
 * - An update is confirmed to Telegram (the next `offset`) only after it was
 *   processed, so a stopped worker or a database error never loses a `/start`.
 *   An update that fails three times is skipped and logged, so one bad update
 *   cannot block the bot.
 * - Telegram answers 409 when another program polls the same bot (a second
 *   worker, the PC and the server with one token) or a webhook is set: the
 *   loop says so in the log and tries again later.
 * - Never logs the token, a chat id in full or the text of a message.
 */
import type { AuditContext } from "@/server/audit";
import { systemContext } from "@/server/audit";
import { resolveTelegramClient, type ResolvedTelegramClient } from "./config";
import { TelegramError } from "./errors";
import { processTelegramUpdate } from "./service";
import type { TelegramClient, TelegramDb, TelegramTokenSource } from "./types";

export type PollingLog = (
  level: "info" | "warn" | "error",
  msg: string,
  extra?: Record<string, unknown>,
) => void;

/** Worker-style JSON lines, as the jobs write them. */
export const jsonLog: PollingLog = (level, msg, extra = {}) => {
  const line = JSON.stringify({ level, msg, ...extra });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export interface PollingState {
  /** Next `offset`: one above the last update processed or skipped. */
  offset: number | undefined;
  /** Failed tries per update id. */
  failures: Map<number, number>;
}

export const newPollingState = (): PollingState => ({ offset: undefined, failures: new Map() });

/** Tries before an update is skipped. */
export const MAX_UPDATE_ATTEMPTS = 3;

export interface PollOnceOptions {
  /** Long-polling wait (default 30 s; 0 answers at once). */
  timeoutSeconds?: number;
  signal?: AbortSignal;
  botUsername?: string | null;
  context?: AuditContext;
  log?: PollingLog;
}

export interface PollOnceResult {
  received: number;
  processed: number;
  linked: number;
  skipped: number;
  /** An update failed and will be read again (the batch stopped there). */
  retrying: boolean;
}

/**
 * One `getUpdates` and the processing of what it returned. Errors of
 * `getUpdates` itself (`TelegramError`) are thrown to the caller.
 */
export async function pollTelegramOnce(
  db: TelegramDb,
  client: TelegramClient,
  state: PollingState,
  options: PollOnceOptions = {},
): Promise<PollOnceResult> {
  const log = options.log ?? jsonLog;
  const updates = await client.getUpdates({
    offset: state.offset,
    timeoutSeconds: options.timeoutSeconds ?? 30,
    signal: options.signal,
  });
  const result: PollOnceResult = {
    received: updates.length,
    processed: 0,
    linked: 0,
    skipped: 0,
    retrying: false,
  };
  for (const update of updates) {
    if (state.offset !== undefined && update.updateId < state.offset) continue;
    try {
      const processed = await processTelegramUpdate(db, client, update.raw, {
        botUsername: options.botUsername,
        context: options.context ?? systemContext("job"),
        log: (line) => log("warn", line),
      });
      result.processed += 1;
      if (processed.linked) result.linked += 1;
      state.failures.delete(update.updateId);
      state.offset = update.updateId + 1;
    } catch (error) {
      const tries = (state.failures.get(update.updateId) ?? 0) + 1;
      const reason =
        error instanceof TelegramError ? error.code : error instanceof Error ? error.name : "unknown";
      if (tries >= MAX_UPDATE_ATTEMPTS) {
        log("error", "telegram update skipped", { updateId: update.updateId, tries, reason });
        state.failures.delete(update.updateId);
        state.offset = update.updateId + 1;
        result.skipped += 1;
        continue;
      }
      state.failures.set(update.updateId, tries);
      log("warn", "telegram update failed, will retry", { updateId: update.updateId, tries, reason });
      result.retrying = true;
      break;
    }
  }
  return result;
}

export interface TelegramPollingOptions {
  signal: AbortSignal;
  /** Default `resolveTelegramClient`; tests pass a fixed client. */
  resolveClient?: (db: TelegramDb) => Promise<ResolvedTelegramClient>;
  timeoutSeconds?: number;
  /** How often the bot in use is looked up again. Default 60 s. */
  refreshMs?: number;
  log?: PollingLog;
  /** Pauses between tries; tests make them short. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * Runs until `signal` aborts. Started by the worker (`npm run worker`) next
 * to the jobs; resolves after the last processed update is confirmed.
 */
export async function runTelegramPolling(db: TelegramDb, options: TelegramPollingOptions): Promise<void> {
  const { signal } = options;
  const log = options.log ?? jsonLog;
  const sleep = options.sleep ?? abortableSleep;
  const resolve = options.resolveClient ?? ((d: TelegramDb) => resolveTelegramClient(d));
  const refreshMs = options.refreshMs ?? 60_000;
  const state = newPollingState();

  let client: TelegramClient | null = null;
  let source: TelegramTokenSource | null = null;
  let botUsername: string | null = null;
  let refreshedAt = -Infinity;
  /** The last state written to the log, so a lasting problem is said once. */
  let said = "";
  /** The bot last announced as polled. */
  let onKey = "";
  let networkDelayMs = 1000;
  const say = (
    key: string,
    level: "info" | "warn" | "error",
    msg: string,
    extra?: Record<string, unknown>,
  ) => {
    if (said === key) return;
    said = key;
    log(level, msg, extra);
  };

  while (!signal.aborted) {
    if (!client || Date.now() - refreshedAt >= refreshMs) {
      try {
        const resolved = await resolve(db);
        if (resolved.source !== source) state.offset = undefined;
        client = resolved.client;
        source = resolved.source;
        refreshedAt = Date.now();
        botUsername = source === "mock" ? null : (await client.getMe()).username;
      } catch (error) {
        client = null;
        const code =
          error instanceof TelegramError ? error.code : error instanceof Error ? error.name : "unknown";
        say(`resolve:${code}`, "error", "telegram polling: bot not available", { reason: code });
        await sleep(refreshMs, signal);
        continue;
      }
    }
    if (source === "mock") {
      onKey = "";
      say("mock", "info", "telegram polling off: no bot token (TELEGRAM_BOT_TOKEN or Settings)");
      await sleep(refreshMs, signal);
      client = null;
      continue;
    }
    if (onKey !== `${source}@${botUsername}`) {
      onKey = `${source}@${botUsername}`;
      log("info", "telegram polling on", { bot: `@${botUsername}`, source });
    }
    try {
      const result = await pollTelegramOnce(db, client!, state, {
        timeoutSeconds: options.timeoutSeconds,
        signal,
        botUsername,
        log,
      });
      networkDelayMs = 1000;
      said = "";
      if (result.received > 0)
        log("info", "telegram updates", {
          received: result.received,
          processed: result.processed,
          linked: result.linked,
          skipped: result.skipped,
        });
      if (result.retrying) await sleep(5000, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof TelegramError)) {
        say(`error:${(error as Error)?.name}`, "error", "telegram polling failed", {
          reason: error instanceof Error ? error.name : "unknown",
        });
        await sleep(30_000, signal);
        continue;
      }
      if (error.code === "POLLING_CONFLICT") {
        say(
          "conflict",
          "warn",
          "telegram polling: another program reads this bot (a second worker, another computer with the same token) or a webhook is set; retrying in 30 s",
        );
        await sleep(30_000, signal);
      } else if (error.code === "UNAUTHORIZED") {
        say("unauthorized", "error", "telegram polling: Telegram refused the bot token");
        client = null;
        await sleep(refreshMs, signal);
      } else {
        const retryAfter = Number(error.details.retryAfterSeconds);
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : networkDelayMs;
        log("warn", "telegram polling: Telegram not reachable, retrying", {
          reason: error.code,
          waitMs: wait,
        });
        networkDelayMs = Math.min(networkDelayMs * 2, 60_000);
        await sleep(wait, signal);
      }
    }
  }

  // Confirm what was processed, so the next start does not read it again.
  if (client && source !== "mock" && state.offset !== undefined) {
    try {
      await client.getUpdates({ offset: state.offset, timeoutSeconds: 0 });
    } catch {
      // The worker is stopping; at worst the next start reads those updates again.
    }
  }
}
