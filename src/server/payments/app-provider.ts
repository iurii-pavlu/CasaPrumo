/**
 * The process's Pix provider (B-23; the worker's too since B-25a): one per
 * process, chosen once by the INTER_* variables (`createPixProvider`, B-22).
 * One instance matters for the mock, whose charges live in its store: a
 * repeated Finish must find the charge the first one made. Kept on
 * `globalThis` so the dev server's module reloads do not drop it.
 *
 * On the mock, INTER_MOCK_DIR (B-25a) keeps the stand-in bank in files that
 * the app, the worker and `npm run pix:pay` share; empty, each process has
 * its own bank in memory.
 */
import { createPixProvider, readPixConfig } from "./config";
import { mockStoreFromEnv } from "./mock-file-store";
import type { PixProvider } from "./types";

const KEY = Symbol.for("casaprumo.pixProvider");
type Holder = { [KEY]?: PixProvider };

/** The provider of this process; throws PixError CONFIG_INVALID when Banco Inter is half configured. */
export function appPixProvider(): PixProvider {
  const holder = globalThis as Holder;
  holder[KEY] ??= createPixProvider(process.env, {
    mockStore: readPixConfig().mode === "mock" ? mockStoreFromEnv() : undefined,
  });
  return holder[KEY];
}

/**
 * True when Pix runs on the bank mock (all five INTER_* connection variables
 * empty): the screens then show "Pix test mode", as no QR can be paid. False
 * with the real adapter, and when the configuration is broken (that error
 * shows where a charge is asked for).
 */
export function pixTestMode(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return readPixConfig(env).mode === "mock";
  } catch {
    return false;
  }
}
