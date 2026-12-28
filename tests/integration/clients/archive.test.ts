import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { rowScopeOf, setRowScope, systemScope, type RowScope } from "@/server/access/rows";
import { recordAuditEvent, systemContext, type DbExecutor } from "@/server/audit";
import {
  archiveCopier,
  archiveUntil,
  filesOffsiteKey,
  MemoryOffsiteStore,
  readErasureList,
  runFilesCopy,
  saveErasure,
  thisPanel,
} from "@/server/backups";
import {
  ArchiveError,
  listArchives,
  openArchive,
  readArchive,
  readArchivedPhoto,
} from "@/server/clients/archive";
import { destroyExpiredArchives } from "@/server/clients/archive-expire";
import { archiveStore, recordKey } from "@/server/clients/archive-store";
import { ClientErasureError, previewClientErasure } from "@/server/clients/erase";
import { eraseClientFiles } from "@/server/clients/erase-files";
import { eraseOffsiteCopies, foldersToLeaveOut, repeatErasures } from "@/server/clients/erase-offsite";
import { MemoryFileStorage } from "@/server/files";
import { clientArchivesExpireJob } from "@/server/jobs/client-archives-expire";
import { asOwner, inWorld } from "../installer/world";
import {
  bucketOf,
  contextOf,
  erase,
  FakeAge,
  foldersOf,
  KEY_ENV,
  leaks,
  personOf,
  planted,
  rows,
} from "./erasure-world";
import { PLANTED } from "./plant";

// C-30c on a real PostgreSQL: the photos and the messages of an erased client in the closed archive.
// Only the owner reads them, after naming a reason; they go offsite, through a restore, and are gone
// after five years. Buckets are in memory, age is a fake, the sealing is real.

const BUCKET = "casa-prumo-files";
const SERVER = {
  APP_BASE_URL: "https://painel.example.com",
  BACKUP_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  BACKUP_S3_BUCKET: "casa-prumo-backups",
  BACKUP_S3_ACCESS_KEY_ID: "key-id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  BACKUP_AGE_RECIPIENT: "age1l639uf2uvq7h6mfzth0krcgawpy4n3cq5ezk924wzwg6qgnuhp5qrul8rz",
  S3_ENDPOINT: "http://127.0.0.1:8333",
  S3_BUCKET: BUCKET,
  S3_ACCESS_KEY_ID: "casaprumo",
  S3_SECRET_ACCESS_KEY: "storage-secret",
  ...KEY_ENV,
};
const job = systemContext("job");
const byHand = systemContext("system");
const AFTER = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 9, 9);

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "done";
  } catch (error) {
    if (error instanceof ArchiveError || error instanceof ClientErasureError) return error.code;
    throw error;
  }
};

/** The planted client with their files in the storage, as before the erasure. */
async function withFiles(tx: DbExecutor) {
  const clientId = await planted(tx);
  const storage = new MemoryFileStorage();
  const keys = (
    await rows<{ key: string }>(
      tx,
      sql`select f.s3_key as key from files f
           where f.s3_key ~ '^(jobs|quotes)/' and split_part(f.s3_key, '/', 2) in (
             select j.id::text from jobs j join orders o on o.id = j.order_id where o.client_id = ${clientId}
             union all select q.id::text from quotes q join orders o on o.id = q.order_id where o.client_id = ${clientId})`,
    )
  ).map((r) => r.key);
  for (const key of keys) await storage.put(key, AFTER, "image/webp");
  return { clientId, storage, keys };
}

/** Erased by the owner, the files moved: what `eraseClientAction` does. */
async function erased(tx: DbExecutor, now?: Date) {
  const world = await withFiles(tx);
  const owner = await personOf(tx, "owner");
  await erase(tx, owner, { clientId: world.clientId }, "owner", world.storage, now);
  await eraseClientFiles(tx, world.storage, contextOf(owner, "owner"), {
    clientId: world.clientId,
    env: SERVER,
  });
  return { ...world, owner, store: archiveStore(world.storage, KEY_ENV)! };
}

const open = (tx: DbExecutor, person: string, clientId: string) =>
  openArchive(tx, contextOf(person, "owner"), person, clientId, "claim");

const archiveRow = async (tx: DbExecutor, clientId: string) =>
  (
    await rows<{ erased_at: string; keep_until: string; messages: number; photos: number; gone: boolean }>(
      tx,
      sql`select erased_at, keep_until, messages, photos, destroyed_at is not null as gone
            from client_archives where client_id = ${clientId}`,
    )
  )[0];

const yearsAgo = (years: number, days = 0) => {
  const date = new Date();
  date.setUTCFullYear(date.getUTCFullYear() - years);
  date.setUTCDate(date.getUTCDate() - days);
  return date;
};

describe("the closed archive of an erased client (C-30c)", () => {
  it("keeps the photos and messages, sealed, and no table holds a word of them", async () => {
    await inWorld(async (tx) => {
      const { clientId, storage, keys, owner } = await erased(tx);
      expect(await leaks(tx)).toEqual([]);
      const visits = keys.filter((k) => k.startsWith("jobs/"));
      expect(visits.length).toBe(2);
      expect(keys.length).toBeGreaterThan(visits.length);
      expect([...storage.files.keys()].sort()).toEqual(
        [recordKey(clientId), ...visits.map((k) => `archive/${clientId}/${k}.sealed`)].sort(),
      );
      for (const { body } of storage.files.values()) {
        expect(Buffer.from(body).toString("latin1")).not.toMatch(new RegExp(PLANTED.leaks.join("|"), "i"));
        expect(Buffer.from(body).includes(Buffer.from(AFTER))).toBe(false);
      }
      const row = await archiveRow(tx, clientId);
      expect(row).toMatchObject({ messages: 2, photos: 2, gone: false });
      expect(new Date(row!.keep_until)).toEqual(archiveUntil(new Date(row!.erased_at)));

      // What it is found by, without the person.
      const [item] = await tx.transaction((inner) => listArchives(inner, owner));
      expect(item!.orders.map((o) => o.label)).toContain("#0125");
      expect(JSON.stringify(item)).not.toMatch(new RegExp(PLANTED.leaks.join("|"), "i"));
    });
  });

  it("opens for the owner who names a reason, for half an hour, with an entry in the journal", async () => {
    await inWorld(async (tx) => {
      const { clientId, storage, owner, store } = await erased(tx);
      const opening = await open(tx, owner, clientId);
      const record = await readArchive(tx, store, owner, opening);
      expect(record).toMatchObject({ name: PLANTED.name, phone: PLANTED.phone });
      expect(record.messages).toHaveLength(2);
      expect(record.messages).toContainEqual(
        expect.objectContaining({ orderNumber: 125, text: "Olá, Zuleide!", kind: "service" }),
      );
      expect(record.photos.map((p) => p.kind).sort()).toEqual(["after", "measurement"]);
      for (const index of [0, 1]) {
        const found = await readArchivedPhoto(tx, store, owner, opening, index);
        expect(Uint8Array.from(found!.bytes)).toEqual(AFTER);
      }
      expect(await readArchivedPhoto(tx, store, owner, opening, 2)).toBeNull();
      // One that no table knew (an upload that failed half-way) is shown too, without its order.
      const [visit] = (await foldersOf(tx, clientId)).filter((f) => f.startsWith("jobs/"));
      await storage.put(`${visit}before/stray.webp`, AFTER, "image/webp");
      await eraseClientFiles(tx, storage, contextOf(owner, "owner"), { clientId, again: true, env: SERVER });
      expect((await readArchive(tx, store, owner, opening)).photos[2]).toMatchObject({
        kind: "before",
        orderNumber: null,
        mime: "image/webp",
      });
      expect((await readArchivedPhoto(tx, store, owner, opening, 2))!.bytes.equals(AFTER)).toBe(true);
      const [entry] = await rows<{ summary_ru: string; actor_id: string }>(
        tx,
        sql`select summary_ru, actor_id from audit_events where action = 'archive_open' and entity_id = ${clientId}`,
      );
      expect(entry!.actor_id).toBe(owner);
      expect(entry!.summary_ru).toContain("#0125");
      expect(entry!.summary_ru).toContain("претензия");
      // Neither the journal nor the list of openings names the person.
      expect(await leaks(tx)).toEqual([]);
      const [item] = await tx.transaction((inner) => listArchives(inner, owner));
      expect(item!.openings).toMatchObject([{ reason: "claim" }]);

      await rows(
        tx,
        sql`update client_archive_openings set opened_at = now() - interval '31 minutes' returning id`,
      );
      expect(await codeOf(readArchive(tx, store, owner, opening))).toBe("CLOSED");
      expect(await codeOf(readArchivedPhoto(tx, store, owner, opening, 0))).toBe("CLOSED");
      // Another key, as on a server restored without the old SECRETS_MASTER_KEY.
      const other = { ...store, key: Buffer.alloc(32, 1) };
      await expect(readArchive(tx, other, owner, await open(tx, owner, clientId))).rejects.toMatchObject({
        code: "SECRET_UNREADABLE",
      });
    });
  });

  it("is closed to everyone else, in the service and in the database", async () => {
    await inWorld(async (tx, w) => {
      const { clientId, owner, store } = await erased(tx);
      const opening = await open(tx, owner, clientId);
      const manager = await personOf(tx, "manager");
      const accountant = await personOf(tx, "accountant");
      for (const id of [manager, accountant, w.installerA]) {
        expect(await codeOf(open(tx, id, clientId))).toBe("FORBIDDEN");
        expect(await codeOf(readArchive(tx, store, id, opening))).toBe("FORBIDDEN");
        expect(await codeOf(tx.transaction((inner) => listArchives(inner, id)))).toBe("FORBIDDEN");
      }
      /** Rows seen or changed, or the database's error. */
      const direct = async (scope: RowScope, statement: ReturnType<typeof sql>): Promise<number | string> => {
        try {
          return await tx.transaction(async (inner) => {
            await setRowScope(inner, scope);
            return (await inner.execute(statement)).rowCount ?? 0;
          });
        } catch (error) {
          return (error as { cause?: { message?: string } }).cause?.message ?? "error";
        }
      };
      const asOwnerScope = rowScopeOf({ role: "owner", personId: owner });
      const call = sql`select open_client_archive(${clientId}::uuid, 'claim')`;
      const ownerOnly = "a client archive is opened by the owner only";
      expect(await direct(rowScopeOf({ role: "manager", personId: manager }), call)).toBe(ownerOnly);
      expect(await direct(rowScopeOf({ role: "owner", personId: manager }), call)).toBe(ownerOnly);
      expect(await direct(systemScope, call)).toBe(ownerOnly);
      for (const table of ["client_archives", "client_archive_openings"]) {
        const all = sql`select 1 from ${sql.identifier(table)}`;
        expect(await direct(rowScopeOf({ role: "manager", personId: manager }), all)).toBe(0);
        expect(await direct(rowScopeOf({ role: "accountant", personId: accountant }), all)).toBe(0);
        expect(await direct(asOwnerScope, all)).toBe(1);
        expect(await direct(asOwnerScope, sql`delete from ${sql.identifier(table)}`)).toMatch(
          /permission denied/,
        );
      }
      // Not without the entry, not for longer, not for a reason of one's own.
      expect(
        await direct(
          asOwnerScope,
          sql`insert into client_archive_openings (client_id, opened_by, reason) values (${clientId}, ${owner}, 'claim')`,
        ),
      ).toMatch(/permission denied/);
      expect(
        await direct(asOwnerScope, sql`update client_archives set keep_until = now() + interval '9 years'`),
      ).toMatch(/permission denied/);
      expect(await direct(asOwnerScope, sql`update client_archives set destroyed_at = now()`)).toMatch(
        /client_archives_destroyed/,
      );
      expect(
        await direct(asOwnerScope, sql`select open_client_archive(${clientId}::uuid, 'Zuleide')`),
      ).toMatch(/client_archive_openings_reason/);
    });
  });

  it("without a place for it nothing is erased, and a storage that fails leaves the client as they were", async () => {
    await inWorld(async (tx) => {
      const { clientId, storage } = await withFiles(tx);
      const owner = await personOf(tx, "owner");
      const preview = await previewClientErasure(tx, owner, clientId);
      expect(preview.archiveUntil).not.toBeNull();
      expect(await codeOf(erase(tx, owner, { clientId }, "owner", null))).toBe("ARCHIVE");
      const down = vi.spyOn(storage, "put").mockRejectedValue(new Error("storage is down"));
      await expect(erase(tx, owner, { clientId }, "owner", storage)).rejects.toThrow("storage is down");
      down.mockRestore();
      expect((await leaks(tx)).length).toBeGreaterThan(0);
      expect(await archiveRow(tx, clientId)).toBeUndefined();

      // Nobody's messages or photos: nothing to keep, so no archive, and no place is needed.
      const [bare] = await rows<{ id: string }>(
        tx,
        sql`insert into clients (name, phone_e164, city_id) select 'Outro Teste', '+5547900000077', id from cities order by id limit 1 returning id`,
      );
      expect((await previewClientErasure(tx, owner, bare!.id)).archiveUntil).toBeNull();
      await erase(tx, owner, { clientId: bare!.id, typedName: "Outro Teste" }, "owner", null);
      expect(await archiveRow(tx, bare!.id)).toBeUndefined();
      // Nor can one be made for a live client.
      await expect(
        tx.transaction(async (inner) => {
          await inner.execute(sql`reset role`);
          await inner.execute(
            sql`insert into client_archives (client_id, erased_at, keep_until)
                values (${clientId}, now(), (now() at time zone 'UTC' + interval '5 years') at time zone 'UTC')`,
          );
        }),
      ).rejects.toMatchObject({ cause: { message: expect.stringContaining("only with the erasure") } });
    });
  });
});

describe("the archive outside this server (C-30c)", () => {
  const copierOf = (storage: MemoryFileStorage, store: MemoryOffsiteStore) =>
    archiveCopier({
      driver: new FakeAge(),
      store: () => store,
      source: () => bucketOf(storage),
      env: SERVER,
    })!;

  it("is copied offsite first, and only then the copies of the visits' files go", async () => {
    await inWorld(async (tx) => {
      const { clientId, storage, keys } = await withFiles(tx);
      const owner = await personOf(tx, "owner");
      const store = new MemoryOffsiteStore();
      const before = keys.map((k) => filesOffsiteKey(BUCKET, k));
      for (const key of before) store.objects.set(key, Buffer.alloc(300));
      await erase(tx, owner, { clientId }, "owner", storage);
      const offsite = () => [...store.objects.keys()].filter((k) => k.startsWith("files/")).sort();
      const copyArchive = copierOf(storage, store);

      // The photos are not in the archive yet; the nightly copy may run too: nothing of theirs is lost.
      const options = { driver: new FakeAge(), store: () => store, env: SERVER };
      expect(await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive })).toMatchObject({
        done: 0,
        waiting: 1,
      });
      const quotes = keys.filter((k) => k.startsWith("quotes/")).map((k) => filesOffsiteKey(BUCKET, k));
      await runFilesCopy(tx, { ...options, source: () => new MemoryOffsiteStore("memory/files") });
      expect(offsite()).toEqual([...before].sort());
      const list = await readErasureList(store, await thisPanel(tx, SERVER));
      expect(list.entries).toMatchObject([{ clientId, archived: true }]);

      await eraseClientFiles(tx, storage, contextOf(owner, "owner"), { clientId, env: SERVER });
      expect(quotes.length).toBeGreaterThan(0);
      // A new copier: the storage as it is now.
      expect(
        await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive: copierOf(storage, store) }),
      ).toMatchObject({ done: 1, waiting: 0, files: keys.length });
      expect(offsite()).toEqual([...storage.files.keys()].map((k) => filesOffsiteKey(BUCKET, k)).sort());
      // The nightly copy finds all of it there.
      expect(await runFilesCopy(tx, { ...options, source: () => bucketOf(storage) })).toMatchObject({
        uploaded: 0,
        present: 3,
        erased: 0,
      });
    });
  });

  it("is deleted on its day, five years after the erasure, here and offsite, and not a day before", async () => {
    await inWorld(async (tx) => {
      const { clientId, storage, owner, store } = await erased(tx, yearsAgo(5, -1));
      const offsite = new MemoryOffsiteStore();
      const copyArchive = copierOf(storage, offsite);
      await eraseOffsiteCopies(tx, offsite, job, { env: SERVER, copyArchive });
      const expire = () =>
        clientArchivesExpireJob(
          () => storage,
          () => offsite,
          SERVER,
        ).run({ db: tx as never, data: {}, attempt: 1, signal: new AbortController().signal });
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        await expire();
        expect(storage.files.size).toBe(3);
        await readArchive(tx, store, owner, await open(tx, owner, clientId));

        // Two days later: the same client, erased a day more than five years ago.
        await asOwner(tx, async () => {
          await tx.execute(
            sql`update client_archives
                   set erased_at = erased_at - interval '2 days',
                       keep_until = ((erased_at - interval '2 days') at time zone 'UTC' + interval '5 years') at time zone 'UTC'
                 where client_id = ${clientId}`,
          );
        });
        expect(await codeOf(open(tx, owner, clientId))).toBe("NOT_FOUND");
        // Even before the job: a restore leaves it out, the nightly copy sends nothing of it.
        const out = await foldersToLeaveOut(tx, offsite, { env: SERVER });
        expect(out.folders).toContain(`archive/${clientId}/`);
        await expire();
      } finally {
        log.mockRestore();
      }
      expect(storage.files.size).toBe(0);
      expect([...offsite.objects.keys()].filter((k) => k.startsWith("files/"))).toEqual([]);
      expect(await archiveRow(tx, clientId)).toMatchObject({ gone: true });
      const [entry] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'client_archive' and action = 'delete'`,
      );
      expect(entry!.summary_ru).toContain("прошло 5 лет");
      // Again: nothing to do.
      expect(await destroyExpiredArchives(tx, storage, offsite, job, { env: SERVER })).toMatchObject({
        done: 0,
        failed: 0,
      });
    });
  });

  it("also ends on its day when only the list still knows its client; a copy on a PC deletes only its own", async () => {
    await inWorld(async (tx) => {
      const offsite = new MemoryOffsiteStore();
      const here = await thisPanel(tx, SERVER);
      const gone = "0193c000-0000-7000-8000-00000000c30c";
      await saveErasure(offsite, here, {
        clientId: gone,
        erasedAt: yearsAgo(5, 1),
        folders: [],
        archived: true,
      });
      offsite.objects.set(
        `erasures/list-${here.database}-${here.panel}.json`,
        Buffer.from(JSON.stringify({ checkedAt: new Date().toISOString() })),
      );
      const copy = filesOffsiteKey(BUCKET, recordKey(gone));
      offsite.objects.set(copy, Buffer.alloc(300));
      const storage = new MemoryFileStorage();
      await storage.put(recordKey(gone), AFTER, "application/octet-stream");
      const pc = { ...SERVER, APP_BASE_URL: "http://localhost:3000" };
      expect(await destroyExpiredArchives(tx, storage, offsite, job, { env: pc })).toMatchObject({
        files: 1,
      });
      expect(offsite.objects.has(copy)).toBe(true);
      expect(await destroyExpiredArchives(tx, storage, offsite, job, { env: SERVER })).toMatchObject({
        copies: 1,
      });
      expect(offsite.objects.has(copy)).toBe(false);
      // The entry stays on the list for ever: the next nights find nothing, which is not a failure.
      expect(await destroyExpiredArchives(tx, storage, offsite, job, { env: SERVER })).toEqual({
        done: 0,
        files: 0,
        copies: 0,
        failed: 0,
      });
    });
  });

  describe("after a restore from a backup older than the erasure", () => {
    const entry = (tx: DbExecutor, action: string) =>
      recordAuditEvent(tx, byHand, {
        section: "reports",
        action,
        entityType: "backup",
        entityId: "base_000000010000000000000001",
        summaryRu: "База восстановлена из бэкапа",
      });

    /** The client as the backup has them, erased `erasedAt` on the server with an archive. */
    async function broughtBack(tx: DbExecutor, erasedAt = new Date(Date.now() - 24 * 3_600_000)) {
      const world = await withFiles(tx);
      const store = new MemoryOffsiteStore();
      const here = await thisPanel(tx, SERVER);
      await saveErasure(store, here, { clientId: world.clientId, erasedAt, folders: [], archived: true });
      store.objects.set(
        `erasures/list-${here.database}-${here.panel}.json`,
        Buffer.from(JSON.stringify({ checkedAt: new Date().toISOString() })),
      );
      await entry(tx, "backup");
      await entry(tx, "restore");
      const repeat = () =>
        asOwner(tx, () =>
          repeatErasures(tx, store, world.storage, byHand, {
            env: SERVER,
            copyArchive: copierOf(world.storage, store),
          }),
        );
      return { ...world, store, erasedAt, repeat };
    }

    it("the client goes into the archive again, until the same day", async () => {
      await inWorld(async (tx) => {
        const { clientId, storage, erasedAt, repeat } = await broughtBack(tx);
        expect(await repeat()).toMatchObject({ repeated: 1, filesLeft: 0, problems: [] });
        expect(await leaks(tx)).toEqual([]);
        const row = await archiveRow(tx, clientId);
        expect(row).toMatchObject({ messages: 2, photos: 2, gone: false });
        expect(new Date(row!.keep_until)).toEqual(archiveUntil(erasedAt));
        const owner = await personOf(tx, "owner");
        const kept = archiveStore(storage, KEY_ENV)!;
        const record = await readArchive(tx, kept, owner, await open(tx, owner, clientId));
        expect(record.messages.map((m) => m.text)).toContain("Olá, Zuleide!");
        expect([...storage.files.keys()].every((k) => k.startsWith(`archive/${clientId}/`))).toBe(true);
      });
    });

    it("the archive made at the erasure is kept, not replaced by the poorer one of the backup", async () => {
      await inWorld(async (tx) => {
        const { clientId, storage, store, repeat } = await broughtBack(tx);
        const copy = filesOffsiteKey(BUCKET, recordKey(clientId));
        store.objects.set(copy, Buffer.alloc(300));
        // A new server: its storage is still empty, the files come later.
        const original = filesOffsiteKey(BUCKET, `${(await jobFolder(tx, clientId))!}after/late.webp`);
        store.objects.set(original, Buffer.alloc(300));
        storage.files.clear();
        expect(await repeat()).toMatchObject({ repeated: 1, filesLeft: 0, problems: [] });
        expect(storage.files.size).toBe(0);
        expect(await archiveRow(tx, clientId)).toMatchObject({ messages: null, gone: false });
        // A photo that is offsite outside the archive is not known to be in it: it stays, and comes back.
        expect(store.objects.has(copy)).toBe(true);
        expect(store.objects.has(original)).toBe(true);
        const { folders } = await foldersToLeaveOut(tx, store, { env: SERVER });
        const theirs = await foldersOf(tx, clientId);
        for (const folder of theirs) expect(folders.has(folder)).toBe(folder.startsWith("quotes/"));

        // `files-restore` brings the archive first; the 5-minute job in between must not take the photo.
        const folder = (await jobFolder(tx, clientId))!;
        await storage.put(recordKey(clientId), AFTER, "application/octet-stream");
        const between = { env: SERVER, copyArchive: copierOf(storage, store) };
        expect(await eraseOffsiteCopies(tx, store, job, between)).toMatchObject({ done: 0, waiting: 1 });
        expect(store.objects.has(original)).toBe(true);
        // Then the photo, moves it in and counts.
        await storage.put(`${folder}after/late.webp`, AFTER, "image/webp");
        expect(await eraseClientFiles(tx, storage, byHand, { again: true, env: SERVER })).toMatchObject({
          archived: 1,
          failed: 0,
        });
        expect(await archiveRow(tx, clientId)).toMatchObject({ photos: 1 });
        // Running `files-restore` again finds nothing new, which is not a failure.
        expect(await eraseClientFiles(tx, storage, byHand, { again: true, env: SERVER })).toEqual({
          done: 1,
          files: 0,
          archived: 0,
          failed: 0,
        });
        await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive: copierOf(storage, store) });
        expect(store.objects.has(original)).toBe(false);
      });
    });

    it("an archive whose five years are over is not made again", async () => {
      await inWorld(async (tx) => {
        const { clientId, storage, repeat } = await broughtBack(tx, yearsAgo(5, 1));
        expect(await repeat()).toMatchObject({ repeated: 1, filesLeft: 0, problems: [] });
        expect(await archiveRow(tx, clientId)).toBeUndefined();
        expect(storage.files.size).toBe(0);
      });
    });

    const jobFolder = async (tx: DbExecutor, clientId: string) =>
      (
        await rows<{ folder: string }>(
          tx,
          sql`select 'jobs/' || j.id || '/' as folder from jobs j join orders o on o.id = j.order_id where o.client_id = ${clientId} limit 1`,
        )
      )[0]?.folder;
  });
});
