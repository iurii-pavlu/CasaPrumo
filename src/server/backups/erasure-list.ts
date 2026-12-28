/**
 * The list of erased clients outside the database (LGPD, C-30b; docs/LGPD.md «Backups»,
 * docs/adr/0016-client-erasure.md). A backup older than an erasure does not know about it, so
 * after a restore the person would be back. The list is what the restore reads to erase them again
 * (`repeatErasures`, src/server/clients/erase-offsite.ts).
 *
 * One small object per client in the offsite bucket, `erasures/<client id>.json`: the client's
 * random id, when they were erased, and the storage folders of their visits and quotes (random ids
 * too, already readable in the names of the offsite files). Never a name, a phone or an order
 * number. It is the one thing sent there without age: the server has no private key, and the list
 * must be readable to check a restore without the owner's key.
 */
import { Readable } from "node:stream";
import * as schema from "@/db/schema";
import { systemScope, withRowScope } from "@/server/access/rows";
import type { OffsiteStore } from "./offsite-store";
import type { BackupDb } from "./types";

/** Folder of the list in the offsite bucket. */
export const ERASURES = "erasures";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LIST_KEY = new RegExp(`^${ERASURES}/(${UUID})\\.json$`);

/** The only storage folders an erasure may empty. */
export const ERASED_FOLDER = new RegExp(`^(jobs|quotes)/${UUID}/$`);

export interface SavedErasure {
  clientId: string;
  erasedAt: Date;
  /** e.g. `jobs/<job id>/`, `quotes/<quote id>/`. */
  folders: string[];
}

const keyOf = (clientId: string) => `${ERASURES}/${clientId}.json`;

/** The client ids on the list, from the object names alone. Throws on an object that is not of the list. */
export async function savedErasureIds(store: OffsiteStore, signal?: AbortSignal): Promise<string[]> {
  return [...(await store.list(`${ERASURES}/`, signal)).keys()].sort().map((key) => {
    const id = LIST_KEY.exec(key)?.[1];
    if (!id) throw new Error(`Unexpected object in the list of erased clients: ${key}`);
    return id;
  });
}

/** The entry's fields, not checked yet; none when it is not a JSON object: the caller then stops. */
function parsed(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

async function readErasure(
  store: OffsiteStore,
  clientId: string,
  signal?: AbortSignal,
): Promise<SavedErasure> {
  const chunks: Buffer[] = [];
  for await (const chunk of await store.get(keyOf(clientId), signal))
    chunks.push(Buffer.from(chunk as Uint8Array));
  const entry = parsed(Buffer.concat(chunks).toString("utf8"));
  const erasedAt = new Date(typeof entry.erasedAt === "string" ? entry.erasedAt : NaN);
  const folders = entry.folders;
  if (
    entry.clientId !== clientId ||
    Number.isNaN(erasedAt.getTime()) ||
    !Array.isArray(folders) ||
    !folders.every((f): f is string => typeof f === "string" && ERASED_FOLDER.test(f))
  )
    throw new Error(`The entry of erased client ${clientId} cannot be read (${keyOf(clientId)})`);
  return { clientId, erasedAt, folders };
}

/** Every erasure on the list. Throws when one cannot be read: an erasure is never skipped silently. */
export async function savedErasures(store: OffsiteStore, signal?: AbortSignal): Promise<SavedErasure[]> {
  const saved: SavedErasure[] = [];
  for (const id of await savedErasureIds(store, signal)) saved.push(await readErasure(store, id, signal));
  return saved;
}

/**
 * Puts one erasure on the list. An entry that is there keeps its time and its folders: after a
 * restore the database may know fewer of them than the list does.
 */
export async function saveErasure(
  store: OffsiteStore,
  erasure: SavedErasure,
  signal?: AbortSignal,
): Promise<void> {
  const key = keyOf(erasure.clientId);
  const there = (await store.list(key, signal)).has(key)
    ? await readErasure(store, erasure.clientId, signal)
    : null;
  const folders = [...new Set([...(there?.folders ?? []), ...erasure.folders])].sort();
  if (there && folders.length === there.folders.length) return;
  const body = Buffer.from(
    JSON.stringify({
      clientId: erasure.clientId,
      erasedAt: (there?.erasedAt ?? erasure.erasedAt).toISOString(),
      folders,
    }),
  );
  await store.put(key, Readable.from([body]), body.length, signal, "application/json");
}

/** The storage folders of every erased client the database knows. */
export async function erasedFolders(db: BackupDb): Promise<Set<string>> {
  const rows = await withRowScope(db, systemScope, (tx) =>
    tx.select({ folders: schema.clientErasures.filePrefixes }).from(schema.clientErasures),
  );
  return new Set(rows.flatMap((row) => row.folders));
}

/** Whether the storage object `key` is in one of `folders`. */
export function inFolders(key: string, folders: ReadonlySet<string>): boolean {
  return folders.has(`${key.split("/", 2).join("/")}/`);
}
