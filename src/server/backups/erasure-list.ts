/**
 * The list of erased clients outside the database (LGPD, C-30b; docs/LGPD.md «Backups»,
 * docs/adr/0016-client-erasure.md). A backup older than an erasure does not know about it, so
 * after a restore the person would be back. The list is what the restore reads to erase them again
 * (`repeatErasures`, src/server/clients/erase-offsite.ts).
 *
 * One small object per client in the offsite bucket, `erasures/<client id>.json`: the client's
 * random id, the storage folders of their visits and quotes (random ids too, already readable in
 * the names of the offsite files), and which panel erased them when. Never a name, a phone or an
 * order number. Also whether their photos and messages were kept in a closed archive (C-30c), so that a
 * restore keeps them again, for the same five years. It is the one thing sent there without age: the server has no private key, and the
 * list must be readable to check a restore without the owner's key.
 *
 * Two things can be wrong with a list, and neither may pass quietly:
 * - An entry of another panel: a copy of the database on a PC holds the same client ids, and a
 *   client erased there for practice is alive on the server. So an entry names the panel it comes
 *   from (`ErasurePanel`), and only an entry of this one is repeated.
 * - A list that is missing or old: `erasures/list-<database>-<panel>.json` says when the worker
 *   last compared the whole list with the database (`keepErasureList`, every hour).
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { eq, isNotNull, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { systemScope, withRowScope } from "@/server/access/rows";
import type { OffsiteStore } from "./offsite-store";
import type { BackupDb } from "./types";

/** Folder of the list in the offsite bucket. */
export const ERASURES = "erasures";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ENTRY_KEY = new RegExp(`^${ERASURES}/(${UUID})\\.json$`);
const CHECKED_KEY = new RegExp(`^${ERASURES}/list-(\\d{1,20})-(local|[0-9a-f]{16})\\.json$`);

/** The only storage folders an erasure may empty. */
export const ERASED_FOLDER = new RegExp(`^(jobs|quotes)/${UUID}/$`);

/** Folder of the closed archives of erased clients in the file storage (C-30c). */
export const ARCHIVE = "archive";
const ARCHIVE_FOLDER = new RegExp(`^${ARCHIVE}/${UUID}/$`);

/** Where a client's closed archive is: `archive/<client id>/`. */
export function archiveFolder(clientId: string): string {
  const folder = `${ARCHIVE}/${clientId}/`;
  if (!ARCHIVE_FOLDER.test(folder)) throw new Error("Not the id of a client");
  return folder;
}

/** Until when the archive of a client erased at `erasedAt` is kept: the day the database checks too. */
export function archiveUntil(erasedAt: Date): Date {
  const until = new Date(erasedAt);
  until.setUTCFullYear(until.getUTCFullYear() + ARCHIVE_YEARS);
  // Erased on 29 February: five years later that is 28 February, as PostgreSQL counts.
  if (until.getUTCMonth() !== erasedAt.getUTCMonth()) until.setUTCDate(0);
  return until;
}
/** How long photos and messages are kept for a claim (the owner's word, Dec 28). */
export const ARCHIVE_YEARS = 5;

/** Which panel an erasure was made on. */
export interface ErasurePanel {
  /** PostgreSQL's system identifier: the same in every copy restored from this database's backups. */
  database: string;
  /** The panel's address, hashed, or `local` for one on a PC: what tells such copies apart. */
  panel: string;
}

export interface SavedErasure {
  clientId: string;
  /** e.g. `jobs/<job id>/`, `quotes/<quote id>/`. */
  folders: string[];
  /** Whether photos and messages were kept in the closed archive, `archive/<client id>/`, until `archiveUntil`. */
  archived: boolean;
  /** The panels that erased this client, each with its time. */
  erasedOn: (ErasurePanel & { erasedAt: Date })[];
}

export interface ErasureList {
  entries: SavedErasure[];
  /** Ids of entries that cannot be read. */
  unreadable: string[];
  /** Objects in the folder that are not of the list. */
  unexpected: string[];
  /** When the list was last compared with this panel's database; null when it never was, or is gone. */
  checkedAt: Date | null;
}

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** The `panel` of an APP_BASE_URL: a hash, so that the list names no address. */
export function panelOf(baseUrl: string | undefined): string {
  const url = baseUrl?.trim();
  if (!url) return "local";
  const host = new URL(url).hostname.toLowerCase();
  return LOCAL.test(host) ? "local" : createHash("sha256").update(host).digest("hex").slice(0, 16);
}

/** This panel: the database `db` is, at the address of APP_BASE_URL. */
export async function thisPanel(
  db: BackupDb,
  env: Record<string, string | undefined> = process.env,
): Promise<ErasurePanel> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select system_identifier::text as id from pg_control_system()`,
  );
  return { database: rows[0]!.id, panel: panelOf(env.APP_BASE_URL) };
}

/**
 * Whether what `from` says holds for `here`. The same database at the same address; and a copy on a
 * PC goes by the server's list too (never the other way round), so a trial restore there does not
 * keep the people erased since.
 */
export const isFrom = (from: ErasurePanel, here: ErasurePanel): boolean =>
  from.database === here.database && (from.panel === here.panel || here.panel === "local");

/** When this panel's client was erased, by an entry that is certainly about them; else null. */
export function erasedHere(erasure: SavedErasure, here: ErasurePanel): Date | null {
  const times = erasure.erasedOn.filter((e) => isFrom(e, here)).map((e) => e.erasedAt.getTime());
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

const keyOf = (clientId: string) => `${ERASURES}/${clientId}.json`;
const checkedKeyOf = (panel: ErasurePanel) => `${ERASURES}/list-${panel.database}-${panel.panel}.json`;

/** The object's fields, not checked yet; none when it is not a JSON object. */
async function fieldsOf(
  store: OffsiteStore,
  key: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of await store.get(key, signal)) chunks.push(Buffer.from(chunk as Uint8Array));
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof value === "object" && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

const timeOf = (value: unknown) => new Date(typeof value === "string" ? value : NaN);
const isTime = (date: Date) => !Number.isNaN(date.getTime());

/** One entry, or null when it cannot be read. A bucket that does not answer throws. */
async function readErasure(
  store: OffsiteStore,
  clientId: string,
  signal?: AbortSignal,
): Promise<SavedErasure | null> {
  const { clientId: id, folders, erasedOn, archived } = await fieldsOf(store, keyOf(clientId), signal);
  if (id !== clientId || !Array.isArray(folders) || !Array.isArray(erasedOn)) return null;
  if (!folders.every((f): f is string => typeof f === "string" && ERASED_FOLDER.test(f))) return null;
  const on: SavedErasure["erasedOn"] = [];
  for (const item of erasedOn as unknown[]) {
    const e = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const erasedAt = timeOf(e.erasedAt);
    if (typeof e.database !== "string" || typeof e.panel !== "string" || !isTime(erasedAt)) return null;
    on.push({ database: e.database, panel: e.panel, erasedAt });
  }
  return on.length > 0 ? { clientId, folders, archived: archived === true, erasedOn: on } : null;
}

/** The whole list as `here` sees it. What cannot be read is named, never skipped silently. */
export async function readErasureList(
  store: OffsiteStore,
  here: ErasurePanel,
  signal?: AbortSignal,
): Promise<ErasureList> {
  const list: ErasureList = { entries: [], unreadable: [], unexpected: [], checkedAt: null };
  for (const key of [...(await store.list(`${ERASURES}/`, signal)).keys()].sort()) {
    const clientId = ENTRY_KEY.exec(key)?.[1];
    const [, database, panel] = CHECKED_KEY.exec(key) ?? [];
    if (clientId) {
      const entry = await readErasure(store, clientId, signal);
      if (entry) list.entries.push(entry);
      else list.unreadable.push(clientId);
    } else if (database && panel) {
      if (!isFrom({ database, panel }, here)) continue;
      const at = timeOf((await fieldsOf(store, key, signal)).checkedAt);
      if (isTime(at) && (!list.checkedAt || at > list.checkedAt)) list.checkedAt = at;
    } else list.unexpected.push(key);
  }
  return list;
}

/**
 * Whether this is a copy, on a PC, of a server's database: the server compares that list too. Such a
 * copy reads the list, but its own erasures stay on the PC: it writes and deletes nothing offsite.
 */
export async function isPracticeCopy(
  store: OffsiteStore,
  here: ErasurePanel,
  signal?: AbortSignal,
): Promise<boolean> {
  if (here.panel !== "local") return false;
  const keys = [...(await store.list(`${ERASURES}/list-${here.database}-`, signal)).keys()];
  return keys.some((key) => (CHECKED_KEY.exec(key)?.[2] ?? "local") !== "local");
}

const putJson = (store: OffsiteStore, key: string, value: unknown, signal?: AbortSignal) => {
  const body = Buffer.from(JSON.stringify(value));
  return store.put(key, Readable.from([body]), body.length, signal, "application/json");
};

/** One erasure as the database knows it. */
export interface KnownErasure {
  clientId: string;
  erasedAt: Date;
  folders: readonly string[];
  archived?: boolean;
}

/**
 * Puts one erasure of the panel `here` on the list; answers the entry as it is there now. An entry that is
 * there keeps its folders and its times: after a restore the database may know fewer of them than
 * the list does. One that cannot be read is written anew.
 */
export async function saveErasure(
  store: OffsiteStore,
  here: ErasurePanel,
  erasure: KnownErasure,
  signal?: AbortSignal,
): Promise<{ changed: boolean; entry: SavedErasure }> {
  const { clientId, erasedAt } = erasure;
  const key = keyOf(clientId);
  const there = (await store.list(key, signal)).has(key) ? await readErasure(store, clientId, signal) : null;
  const folders = [...new Set([...(there?.folders ?? []), ...erasure.folders])].sort();
  const known = there?.erasedOn.some((e) => e.database === here.database && e.panel === here.panel);
  const archived = (there?.archived ?? false) || (erasure.archived ?? false);
  if (there && known && folders.length === there.folders.length && archived === there.archived)
    return { changed: false, entry: there };
  const erasedOn = [...(there?.erasedOn ?? []), ...(known ? [] : [{ ...here, erasedAt }])];
  const entry: SavedErasure = { clientId, folders, archived, erasedOn };
  await putJson(store, key, entry, signal);
  return { changed: true, entry };
}

/**
 * Puts on the list every erasure this database knows and the list lacks (a new or an emptied
 * bucket, a deleted entry), then notes that the list was compared now. Returns how many it put
 * back. Throws when one cannot be written: the note then keeps its old time. A practice copy
 * changes nothing.
 */
export async function keepErasureList(
  db: BackupDb,
  store: OffsiteStore,
  here: ErasurePanel,
  { now = () => new Date(), signal }: { now?: () => Date; signal?: AbortSignal } = {},
): Promise<number> {
  if (await isPracticeCopy(store, here, signal)) return 0;
  const at = now();
  const rows = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        clientId: schema.clientErasures.clientId,
        erasedAt: schema.clientErasures.erasedAt,
        folders: schema.clientErasures.filePrefixes,
        archived: isNotNull(schema.clientArchives.clientId).mapWith(Boolean),
      })
      .from(schema.clientErasures)
      .leftJoin(schema.clientArchives, eq(schema.clientArchives.clientId, schema.clientErasures.clientId)),
  );
  let saved = 0;
  for (const row of rows) if ((await saveErasure(store, here, row, signal)).changed) saved += 1;
  await putJson(store, checkedKeyOf(here), { checkedAt: at.toISOString() }, signal);
  return saved;
}

export interface ErasedFolders {
  /** Nothing of these is copied offsite: folders of erased clients, and archives past their day. */
  never: Set<string>;
  /**
   * Of those, the ones whose copies offsite go now. Not the visits of a client whose closed archive is
   * not offsite yet: until then these copies are the only ones, and `eraseOffsiteCopies` deletes them.
   */
  sweep: Set<string>;
  /** Of those, the ones a restore of the files leaves out: photos not in an archive offsite come back to go there. */
  leaveOut: Set<string>;
}

/** What `never`, `sweep` and `leaveOut` hold of one erasure. `archive`: until when it is kept, or null without one. */
export function foldersOfErasure(
  folders: ErasedFolders,
  erasure: { clientId: string; folders: readonly string[]; archive: Date | null; offsiteDone: boolean },
  now: Date = new Date(),
): void {
  const { archive } = erasure;
  const kept = archive !== null && archive > now;
  for (const folder of erasure.folders) {
    folders.never.add(folder);
    if (!kept || erasure.offsiteDone) folders.sweep.add(folder);
    if (!kept || !folder.startsWith("jobs/")) folders.leaveOut.add(folder);
  }
  if (archive !== null && !kept)
    for (const set of [folders.never, folders.sweep, folders.leaveOut])
      set.add(archiveFolder(erasure.clientId));
}

/** The storage folders of every erased client the database knows. */
export async function erasedFolders(db: BackupDb, now: Date = new Date()): Promise<ErasedFolders> {
  const rows = await withRowScope(db, systemScope, (tx) =>
    tx
      .select({
        clientId: schema.clientErasures.clientId,
        folders: schema.clientErasures.filePrefixes,
        offsiteErasedAt: schema.clientErasures.offsiteErasedAt,
        archive: schema.clientArchives.keepUntil,
      })
      .from(schema.clientErasures)
      .leftJoin(schema.clientArchives, eq(schema.clientArchives.clientId, schema.clientErasures.clientId)),
  );
  const folders: ErasedFolders = { never: new Set(), sweep: new Set(), leaveOut: new Set() };
  for (const { offsiteErasedAt, ...row } of rows)
    foldersOfErasure(folders, { ...row, offsiteDone: offsiteErasedAt !== null }, now);
  return folders;
}

/** Whether the storage object `key` is in one of `folders`. */
export function inFolders(key: string, folders: ReadonlySet<string>): boolean {
  return folders.has(`${key.split("/", 2).join("/")}/`);
}
