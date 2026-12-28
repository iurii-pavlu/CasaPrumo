/**
 * The closed archive of an erased client in the file storage (LGPD, C-30c; docs/LGPD.md «Archive»):
 * what is in `archive/<client id>/`, and how it is sealed. Every object there is encrypted with
 * SECRETS_MASTER_KEY for its own key (AES-256-GCM, `src/server/secrets`), so a photo read from the
 * bucket, or moved to another client's folder, opens nowhere but here. The database holds no word of it.
 *
 *   record.json.sealed                 the messages, who the client was, the orders (`ArchiveRecord`)
 *   jobs/<job id>/after/1.webp.sealed  a photo, under the name it had
 *
 * Who may read it is `archive.ts`: only the owner, after a journal entry.
 */
import { archiveFolder } from "@/server/backups/erasure-list";
import type { FileStorage } from "@/server/files/storage";
import { openBytes, readMasterKey, sealBytes } from "@/server/secrets";

const SEALED = ".sealed";
const RECORD = `record.json${SEALED}`;

export interface ArchivedMessage {
  /** `null` for a message about no order. */
  orderNumber: number | null;
  /** `service`, `marketing`… as in `message_queue.kind`. */
  kind: string;
  text: string;
  /** `prepared` was never sent. */
  status: string;
  /** ISO times. */
  preparedAt: string;
  sentAt: string | null;
}

export interface ArchivedPhoto {
  /** Its key in the storage before, e.g. `jobs/<job id>/after/1.webp`. */
  key: string;
  mime: string;
  /** Null, as `takenAt`, for a photo that no table knew when the record was written. */
  orderNumber: number | null;
  /** `before`, `after`, or `measurement`. */
  kind: string;
  takenAt: string | null;
}

/** What the record holds: enough to tell in a dispute whose photos and messages these are, no more. */
export interface ArchiveRecord {
  version: 1;
  clientId: string;
  erasedAt: string;
  name: string;
  phone: string | null;
  orders: { number: number; status: string; createdAt: string }[];
  messages: ArchivedMessage[];
  photos: ArchivedPhoto[];
}

/** The storage and the key an archive is written with. */
export interface ArchiveStore {
  storage: FileStorage;
  key: Buffer;
}

/** Null without a file storage; throws `SecretError` without SECRETS_MASTER_KEY. */
export function archiveStore(
  storage: FileStorage | null,
  env: Record<string, string | undefined> = process.env,
): ArchiveStore | null {
  return storage && { storage, key: readMasterKey(env) };
}

export const recordKey = (clientId: string) => archiveFolder(clientId) + RECORD;
export const archivedKey = (clientId: string, key: string) => archiveFolder(clientId) + key + SEALED;

const purpose = (key: string) => `client_archive:${key}`;

async function putSealed({ storage, key }: ArchiveStore, at: string, body: Uint8Array): Promise<void> {
  await storage.put(at, sealBytes(body, purpose(at), key), "application/octet-stream");
}

async function readSealed({ storage, key }: ArchiveStore, at: string): Promise<Buffer | null> {
  const sealed = await storage.get(at);
  return sealed && openBytes(sealed, purpose(at), key);
}

export async function writeRecord(store: ArchiveStore, record: ArchiveRecord): Promise<void> {
  await putSealed(store, recordKey(record.clientId), Buffer.from(JSON.stringify(record), "utf8"));
}

/** Null when there is none; throws when it does not open (another master key, a damaged file). */
export async function readRecord(store: ArchiveStore, clientId: string): Promise<ArchiveRecord | null> {
  const body = await readSealed(store, recordKey(clientId));
  return body && (JSON.parse(body.toString("utf8")) as ArchiveRecord);
}

/** Moves one file into the archive. Safe to repeat: the original goes only once its copy is there. */
export async function archiveFile(store: ArchiveStore, clientId: string, key: string): Promise<void> {
  const body = await store.storage.get(key);
  // Another run moved it since the listing.
  if (!body) return;
  await putSealed(store, archivedKey(clientId, key), body);
  await store.storage.delete(key);
}

/** The photos in the archive, by the names they had. */
export async function archivedPhotos(storage: FileStorage, clientId: string): Promise<string[]> {
  const folder = archiveFolder(clientId);
  return (await storage.list(folder))
    .filter((key) => key !== recordKey(clientId) && key.endsWith(SEALED))
    .map((key) => key.slice(folder.length, -SEALED.length))
    .sort();
}

/**
 * The photos that are in the archive: as the record lists them, then the ones it does not know (an
 * upload that failed half-way, a visit planned after the backup the record was made from).
 */
export async function photosOf(storage: FileStorage, record: ArchiveRecord): Promise<ArchivedPhoto[]> {
  const there = new Set(await archivedPhotos(storage, record.clientId));
  const listed = record.photos.filter((p) => there.delete(p.key));
  const others = [...there].map((key): ArchivedPhoto => {
    const kind = key.split("/")[2] ?? "";
    return {
      key,
      // The app stores every photo as WebP.
      mime: key.endsWith(".webp") ? "image/webp" : "application/octet-stream",
      orderNumber: null,
      kind: kind === "before" || kind === "after" ? kind : "measurement",
      takenAt: null,
    };
  });
  return [...listed, ...others];
}

export const readPhoto = (store: ArchiveStore, clientId: string, key: string) =>
  readSealed(store, archivedKey(clientId, key));

/**
 * After an erasure that failed: takes back the record of a client who is still live. Not when there are
 * photos too: then the archive is an old one, from before a restore.
 */
export async function dropRecord(storage: FileStorage, clientId: string): Promise<void> {
  if ((await archivedPhotos(storage, clientId)).length === 0) await storage.delete(recordKey(clientId));
}
