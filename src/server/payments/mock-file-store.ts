/**
 * A bank-mock store kept as files (B-25a), so every process on this machine
 * sees the same stand-in bank: the app (charges at Finish, the webhook's
 * confirmation), the worker (the reconcile job) and `npm run pix:pay` (the
 * "client pays" step of a local run). The default memory store is one per
 * process, and a Pix "paid" in one would be unknown to the others.
 *
 * One JSON file per charge (`charges/<txid>.json`) and per received Pix
 * (`pix/<e2eId>.json`), each written to a temporary file and renamed over the
 * old one, so a reader never sees half a record and two processes writing
 * different records never collide. Local runs and tests only: the real bank
 * keeps its own state. Names are checked against the BCB formats before they
 * become paths.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { PixError } from "./errors";
import { isValidE2eId, isValidTxid } from "./format";
import type { MockPixStore } from "./mock-adapter";
import type { PixCharge, ReceivedPix } from "./types";

/** The variable that turns the file store on; empty keeps the mock in each process's memory. */
export const MOCK_DIR_VAR = "INTER_MOCK_DIR";

function readJson<T>(path: string): T | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(text) as T;
}

/** Writes `value` to `path` through a temporary file and a rename; retries a rename Windows refuses for a moment. */
function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(tmp, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        rmSync(tmp, { force: true });
        throw error;
      }
      // Another process has the file open (Windows): wait a moment, then try again.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt);
    }
  }
}

const reviveCharge = (c: PixCharge): PixCharge => ({
  ...c,
  createdAt: new Date(c.createdAt),
  expiresAt: new Date(c.expiresAt),
});

const revivePix = (p: ReceivedPix): ReceivedPix => ({
  ...p,
  paidAt: new Date(p.paidAt),
  refunds: [...(p.refunds ?? [])],
});

function chargeFile(dir: string, txid: string): string {
  if (!isValidTxid(txid)) throw new PixError("INVALID_INPUT", "txid does not match the BCB format");
  return join(dir, "charges", `${txid}.json`);
}

function pixFile(dir: string, e2eId: string): string {
  if (!isValidE2eId(e2eId)) throw new PixError("INVALID_INPUT", "EndToEndId does not match the BCB format");
  return join(dir, "pix", `${e2eId}.json`);
}

/** The mock's state as files under `dir` (created when missing). */
export function createFilePixStore(dir: string): MockPixStore {
  const root = resolve(dir);
  mkdirSync(join(root, "charges"), { recursive: true });
  mkdirSync(join(root, "pix"), { recursive: true });
  return {
    getCharge: (txid) => {
      const charge = readJson<PixCharge>(chargeFile(root, txid));
      return charge && reviveCharge(charge);
    },
    putCharge: (charge) => writeJson(chargeFile(root, charge.txid), charge),
    getPix: (e2eId) => {
      const pix = readJson<ReceivedPix>(pixFile(root, e2eId));
      return pix && revivePix(pix);
    },
    putPix: (pix) => writeJson(pixFile(root, pix.e2eId), pix),
    listPix: () =>
      readdirSync(join(root, "pix"))
        .filter((name) => name.endsWith(".json") && isValidE2eId(name.slice(0, -5)))
        .map((name) => readJson<ReceivedPix>(join(root, "pix", name)))
        .filter((p): p is ReceivedPix => p !== undefined)
        .map(revivePix),
  };
}

/** The file store when INTER_MOCK_DIR is set, else undefined (the mock's memory store). */
export function mockStoreFromEnv(
  env: Record<string, string | undefined> = process.env,
): MockPixStore | undefined {
  const dir = (env[MOCK_DIR_VAR] ?? "").trim();
  return dir ? createFilePixStore(dir) : undefined;
}
