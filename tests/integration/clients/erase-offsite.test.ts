import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { recordAuditEvent, systemContext, withAudit, type DbExecutor } from "@/server/audit";
import {
  filesOffsiteKey,
  MemoryOffsiteStore,
  readErasureList,
  runFilesCopy,
  saveErasure,
  thisPanel,
  type ArchiveCopier,
} from "@/server/backups";
import { archivedKey } from "@/server/clients/archive-store";
import { closeErasedCharges } from "@/server/clients/erase-charges";
import { eraseClientFiles } from "@/server/clients/erase-files";
import {
  checkErasureList,
  eraseOffsiteCopies,
  foldersToLeaveOut,
  repeatErasures,
} from "@/server/clients/erase-offsite";
import { MemoryFileStorage } from "@/server/files";
import { clientErasuresOffsiteJob } from "@/server/jobs/client-erasures-offsite";
import { clientFilesEraseJob } from "@/server/jobs/client-files";
import { moveOrder, MoveError } from "@/server/orders/moves";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments/mock-adapter";
import { asOwner, inWorld } from "../installer/world";
import {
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

// C-30b on a real PostgreSQL: what an erasure leaves outside the server (the copies of the files at
// the offsite backup, the list of erased clients), what a restored backup brings back, and the Pix
// QR codes that could still be paid. Buckets and bank are in memory, age is a fake.

const BUCKET = "casa-prumo-files";
const ENV = {
  BACKUP_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  BACKUP_S3_BUCKET: "casa-prumo-backups",
  BACKUP_S3_ACCESS_KEY_ID: "key-id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  BACKUP_AGE_RECIPIENT: "age1l639uf2uvq7h6mfzth0krcgawpy4n3cq5ezk924wzwg6qgnuhp5qrul8rz",
  S3_ENDPOINT: "http://127.0.0.1:8333",
  S3_BUCKET: BUCKET,
  S3_ACCESS_KEY_ID: "casaprumo",
  S3_SECRET_ACCESS_KEY: "storage-secret",
};
/** The panel's address, on the server and on a PC. */
const SERVER = { APP_BASE_URL: "https://painel.example.com", ...KEY_ENV };
const PC = { APP_BASE_URL: "http://localhost:3000", ...KEY_ENV };
const job = systemContext("job");
const byHand = systemContext("system");

/** Stands for the closed archive offsite, with every photo that is there (its own tests: archive.test.ts). */
const copied =
  (store: MemoryOffsiteStore): ArchiveCopier =>
  async (clientId) => {
    for (const key of [...store.objects.keys()]) {
      const photo = /^files\/[^/]+\/(jobs\/.*)\.age$/.exec(key)?.[1];
      if (photo) store.objects.set(filesOffsiteKey(BUCKET, archivedKey(clientId, photo)), Buffer.alloc(300));
    }
    return true;
  };
/** What is offsite besides that archive. */
const besides = (store: MemoryOffsiteStore) =>
  [...store.objects.keys()].filter((key) => !key.includes("/archive/")).sort();

/** Moves or removes the files, as the owner's action does right after the erasure. */
const filesGone = (tx: DbExecutor, clientId: string) =>
  eraseClientFiles(tx, new MemoryFileStorage(), job, { clientId, env: SERVER });

const run = (definition: { run: (c: never) => Promise<void> }, tx: DbExecutor) =>
  definition.run({ db: tx, data: {}, attempt: 1, signal: new AbortController().signal } as never);

async function quiet(fn: (logged: () => string) => Promise<void>) {
  const spies = (["error", "warn", "log"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => undefined),
  );
  try {
    await fn(() => JSON.stringify(spies.flatMap((s) => s.mock.calls)));
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

const marks = async (tx: DbExecutor, clientId: string) =>
  (
    await rows(
      tx,
      sql`select files_erased_at is not null as files, offsite_erased_at is not null as offsite, offsite_files_erased as copies
            from client_erasures where client_id = ${clientId}`,
    )
  )[0];

const entriesOf = async (tx: DbExecutor, store: MemoryOffsiteStore) =>
  (await readErasureList(store, await thisPanel(tx, SERVER))).entries;

/** The worker's note that the list was compared with this panel's database. */
async function compared(tx: DbExecutor, store: MemoryOffsiteStore, at = new Date(), env = SERVER) {
  const { database, panel } = await thisPanel(tx, env);
  store.objects.set(
    `erasures/list-${database}-${panel}.json`,
    Buffer.from(JSON.stringify({ checkedAt: at.toISOString() })),
  );
}

const nameOf = async (tx: DbExecutor, clientId: string) =>
  (await rows<{ name: string }>(tx, sql`select name from clients where id = ${clientId}`))[0]!.name;

const lostOrder = async (tx: DbExecutor, clientId: string) =>
  (
    await rows<{ id: string; label: string }>(
      tx,
      sql`select id, '#' || lpad(number::text, 4, '0') as label from orders where client_id = ${clientId} and status = 'lost'`,
    )
  )[0]!;

describe("an erased client outside this server (C-30b)", () => {
  it("is put on the list by ids only, and the offsite copies of their files are deleted", async () => {
    await inWorld(async (tx) => {
      const clientId = await planted(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      await filesGone(tx, clientId);
      const folders = await foldersOf(tx, clientId);
      const store = new MemoryOffsiteStore();
      const other = `jobs/${randomUUID()}/after/a.webp`;
      // Two storage buckets were copied there over time; a database backup is in the same place.
      for (const bucket of [BUCKET, "casa-prumo-files-old"])
        for (const key of [...folders.map((f) => `${f}a.webp`), other])
          store.objects.set(filesOffsiteKey(bucket, key), Buffer.alloc(300));
      store.objects.set("pg/7449/wal_005/x.age", Buffer.alloc(300));

      await quiet(async () => {
        // Off: the erasure waits, nothing is lost.
        await run(
          clientErasuresOffsiteJob(() => null),
          tx,
        );
        expect(await marks(tx, clientId)).toEqual({ files: true, offsite: false, copies: null });
        await run(
          clientErasuresOffsiteJob(
            () => store,
            () => copied(store),
          ),
          tx,
        );
      });
      expect(await marks(tx, clientId)).toEqual({
        files: true,
        offsite: true,
        copies: folders.length * 2,
      });
      expect(besides(store)).toEqual(
        [
          `erasures/${clientId}.json`,
          filesOffsiteKey(BUCKET, other),
          filesOffsiteKey("casa-prumo-files-old", other),
          "pg/7449/wal_005/x.age",
        ].sort(),
      );
      const [entry] = await entriesOf(tx, store);
      expect([...entry!.folders].sort()).toEqual([...folders].sort());
      expect(store.objects.get(`erasures/${clientId}.json`)!.toString()).not.toMatch(
        new RegExp(PLANTED.leaks.join("|"), "i"),
      );
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${clientId} order by seq desc limit 1`,
      );
      expect(journal!.summary_ru).toContain("убраны из внешнего хранилища");
      // Nothing waits any more: the bucket is not even asked.
      const list = vi.spyOn(store, "list");
      expect(await eraseOffsiteCopies(tx, store, job)).toEqual({ done: 0, files: 0, waiting: 0, failed: 0 });
      expect(list).not.toHaveBeenCalled();
    });
  });

  it("waits for the next run when the bucket refuses, and the log names the id only", async () => {
    await inWorld(async (tx) => {
      const clientId = await planted(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      await filesGone(tx, clientId);
      const [folder] = await foldersOf(tx, clientId);
      const store = new MemoryOffsiteStore();
      store.objects.set(filesOffsiteKey(BUCKET, `${folder}a.webp`), Buffer.alloc(300));
      const down = vi.spyOn(store, "delete").mockRejectedValue(new Error(`AccessDenied ${folder}`));
      await quiet(async (logged) => {
        await expect(
          run(
            clientErasuresOffsiteJob(
              () => store,
              () => copied(store),
            ),
            tx,
          ),
        ).rejects.toThrow(/not done offsite yet/);
        expect(logged()).not.toContain(folder);
        // The list was written first: a restore right now would already erase the client again.
        expect((await entriesOf(tx, store)).map((e) => e.clientId)).toEqual([clientId]);
        expect(await marks(tx, clientId)).toMatchObject({ offsite: false });
        down.mockRestore();
        await run(
          clientErasuresOffsiteJob(
            () => store,
            () => copied(store),
          ),
          tx,
        );
      });
      expect(await marks(tx, clientId)).toMatchObject({ offsite: true, copies: 1 });
    });
  });

  it("on a PC copy of the server's database, stays on the PC: nothing is written or deleted offsite", async () => {
    await inWorld(async (tx) => {
      const clientId = await planted(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      await filesGone(tx, clientId);
      const [folder] = await foldersOf(tx, clientId);
      const store = new MemoryOffsiteStore();
      const copy = filesOffsiteKey(BUCKET, `${folder}a.webp`);
      store.objects.set(copy, Buffer.alloc(300));
      await compared(tx, store);
      const before = [...store.objects.keys()].sort();

      expect(await eraseOffsiteCopies(tx, store, job, { env: PC })).toEqual({
        done: 0,
        files: 0,
        waiting: 0,
        failed: 0,
      });
      expect(await checkErasureList(tx, store, { env: PC })).toMatchObject({ putBack: 0 });
      const source = new MemoryOffsiteStore("memory/files");
      const options = { driver: new FakeAge(), store: () => store, source: () => source };
      expect(await runFilesCopy(tx, { ...options, env: { ...ENV, ...PC } })).toMatchObject({ erased: 0 });
      expect([...store.objects.keys()].sort()).toEqual(before);
      expect(await marks(tx, clientId)).toMatchObject({ offsite: false });

      // The same on the server itself does both.
      expect(
        await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive: copied(store) }),
      ).toMatchObject({
        done: 1,
        files: 1,
      });
      expect(store.objects.has(copy)).toBe(false);
    });
  });

  it("is put back on a list that lost it (a new bucket, a deleted entry), every hour", async () => {
    await inWorld(async (tx) => {
      const clientId = await planted(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      await filesGone(tx, clientId);
      const store = new MemoryOffsiteStore();
      await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive: copied(store) });
      store.objects.clear();
      // Marked as done long ago, so the 5-minute job does not look at it again.
      expect(
        await eraseOffsiteCopies(tx, store, job, { env: SERVER, copyArchive: copied(store) }),
      ).toMatchObject({
        done: 0,
      });
      const hourly = clientFilesEraseJob(
        () => null,
        () => store,
        undefined,
        SERVER,
      );
      await quiet(() => run(hourly, tx));
      const list = await readErasureList(store, await thisPanel(tx, SERVER));
      expect(list.entries.map((e) => e.clientId)).toContain(clientId);
      expect([...list.entries.find((e) => e.clientId === clientId)!.folders].sort()).toEqual(
        [...(await foldersOf(tx, clientId))].sort(),
      );
      expect(list.checkedAt).not.toBeNull();
      // It cannot be written: the job fails, and the list does not say it was compared.
      store.objects.clear();
      store.put = () => Promise.reject(new Error("AccessDenied"));
      await quiet(() => expect(run(hourly, tx)).rejects.toThrow("AccessDenied"));
      expect(store.objects.size).toBe(0);
    });
  });

  it("is left out of the nightly copy of the files, also when erased while it runs", async () => {
    await inWorld(async (tx) => {
      const owner = await personOf(tx, "owner");
      const clientId = await planted(tx);
      const [ids] = await rows<{ job: string }>(
        tx,
        sql`select j.id as job from jobs j join orders o on o.id = j.order_id where o.client_id = ${clientId} limit 1`,
      );
      const folder = `jobs/${ids!.job}/`;
      const other = `jobs/${randomUUID()}/a.webp`;
      const source = new MemoryOffsiteStore("memory/files");
      const store = new MemoryOffsiteStore();
      for (const key of [`${folder}1.webp`, `${folder}2.webp`, other])
        source.objects.set(key, Buffer.alloc(1_000));
      const get = source.get.bind(source);
      let erased = false;
      vi.spyOn(source, "get").mockImplementation(async (key) => {
        const body = await get(key);
        if (!erased && key.startsWith(folder)) {
          // The owner erases now: this file was already read, the other one is gone.
          erased = true;
          await erase(tx, owner, { clientId });
          for (const k of [...source.objects.keys()]) if (k.startsWith(folder)) source.objects.delete(k);
        }
        return body;
      });
      const options = { driver: new FakeAge(), store: () => store, source: () => source, env: ENV };
      expect(await runFilesCopy(tx, options)).toMatchObject({ state: "ok", uploaded: 2, erased: 0 });
      // The one already sent stays until the archive with these photos is offsite, then it goes.
      expect([...store.objects.keys()].sort()).toEqual(
        [filesOffsiteKey(BUCKET, other), filesOffsiteKey(BUCKET, `${folder}1.webp`)].sort(),
      );
      await filesGone(tx, clientId);
      expect(await eraseOffsiteCopies(tx, store, job, { copyArchive: copied(store) })).toMatchObject({
        files: 1,
      });
      expect(besides(store).filter((k) => k.startsWith("files/"))).toEqual([filesOffsiteKey(BUCKET, other)]);

      // Left over from anywhere, in the storage and offsite: neither copied nor kept.
      source.objects.set(`${folder}3.webp`, Buffer.alloc(1_000));
      store.objects.set(filesOffsiteKey(BUCKET, `${folder}4.webp`), Buffer.alloc(300));
      expect(await runFilesCopy(tx, options)).toMatchObject({ uploaded: 0, present: 1, erased: 1 });
      expect(besides(store).filter((k) => k.startsWith("files/"))).toEqual([filesOffsiteKey(BUCKET, other)]);
    });
  });
});

describe("a restore from a backup older than an erasure (C-30b)", () => {
  /**
   * The client as the old backup has them, the list as it was written when they were erased on the
   * panel `on`, and the journal entry of the restore.
   */
  async function broughtBack(
    tx: DbExecutor,
    { on = SERVER, restored = true, erasedAt = new Date(Date.now() - 24 * 3_600_000) } = {},
  ) {
    const clientId = await planted(tx);
    const store = new MemoryOffsiteStore();
    // A visit planned after the backup: this database does not know its folder.
    const later = `jobs/${randomUUID()}/`;
    await saveErasure(store, await thisPanel(tx, on), { clientId, erasedAt, folders: [later] });
    await compared(tx, store);
    if (restored) await restore(tx);
    return { clientId, store, erasedAt, later };
  }
  const entry = (tx: DbExecutor, action: string) =>
    recordAuditEvent(tx, byHand, {
      section: "reports",
      action,
      entityType: "backup",
      entityId: "base_000000010000000000000001",
      summaryRu: "База восстановлена из бэкапа",
    });
  /** What `recordRestore` (scripts/backup.mts) writes, after what the backup itself holds. */
  async function restore(tx: DbExecutor) {
    await entry(tx, "backup");
    await entry(tx, "restore");
  }
  const repeat = (tx: DbExecutor, store: MemoryOffsiteStore, storage: MemoryFileStorage | null = null) =>
    asOwner(tx, () => repeatErasures(tx, store, storage, byHand, { env: SERVER }));

  it("erases the client again, with their files, and names the orders the backup shows open", async () => {
    await inWorld(async (tx) => {
      const { clientId, store, erasedAt, later } = await broughtBack(tx);
      const order = await lostOrder(tx, clientId);
      await rows(
        tx,
        sql`update orders set status = 'job_scheduled', lost_reason = null where id = ${order.id} returning id`,
      );
      // Someone who became a client after the backup, erased since.
      const unknown = { clientId: randomUUID(), folder: `quotes/${randomUUID()}/` };
      await saveErasure(store, await thisPanel(tx, SERVER), {
        clientId: unknown.clientId,
        erasedAt,
        folders: [unknown.folder],
      });
      const storage = new MemoryFileStorage();
      const kept = `jobs/${randomUUID()}/a.webp`;
      for (const key of [`${later}a.webp`, `${unknown.folder}a.pdf`, kept]) {
        await storage.put(key, Uint8Array.of(1), "image/webp");
        store.objects.set(filesOffsiteKey(BUCKET, key), Buffer.alloc(300));
      }

      expect(await repeat(tx, store, storage)).toEqual({
        listed: 2,
        repeated: 1,
        openOrders: [order.label],
        filesLeft: 0,
        problems: [],
      });
      expect(await leaks(tx)).toEqual([]);
      const [client] = await rows(
        tx,
        sql`select c.name, c.phone_e164, c.deleted_at, e.erased_by from clients c join client_erasures e on e.client_id = c.id where c.id = ${clientId}`,
      );
      expect(client).toMatchObject({ name: "—", phone_e164: null, erased_by: null });
      expect(new Date(client!.deleted_at as string)).toEqual(erasedAt);
      expect([...storage.files.keys()]).toEqual([kept]);
      expect([...store.objects.keys()].filter((k) => k.startsWith("files/"))).toEqual([
        filesOffsiteKey(BUCKET, kept),
      ]);
      expect(await marks(tx, clientId)).toMatchObject({ files: true, offsite: true });
      // The list still knows the folder this database does not.
      const again = (await entriesOf(tx, store)).find((e) => e.clientId === clientId);
      expect(again!.erasedOn.map((e) => e.erasedAt)).toEqual([erasedAt]);
      expect(again!.folders).toContain(later);
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${clientId} and summary_ru like '%повторно%'`,
      );
      expect(journal!.summary_ru).toContain(order.label);
      // A second run changes nothing.
      expect(await repeat(tx, store, storage)).toEqual({
        listed: 2,
        repeated: 0,
        openOrders: [],
        filesLeft: 0,
        problems: [],
      });
      // A restore of the files leaves out both folders, also the one this database does not know.
      const { folders: out } = await foldersToLeaveOut(tx, store, { env: SERVER });
      expect(out).toContain(later);
      expect(out).toContain(unknown.folder);

      // The owner closes the order again; it cannot be moved on, and once closed it stays closed.
      const owner = await personOf(tx, "owner");
      const move = (from: string, to: string, reason = "") =>
        withAudit(tx, contextOf(owner, "owner"), (inner, audit) =>
          moveOrder(
            inner,
            audit,
            new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() }),
            owner,
            {
              orderNumber: order.label,
              draft: { from, to, refusalReason: reason, overrideReason: "" },
            },
          ),
        ).then(
          () => "moved",
          (error: unknown) => (error instanceof MoveError ? error.code : String(error)),
        );
      expect(await move("job_scheduled", "visit_scheduled")).toBe("NOT_FOUND");
      expect(await move("job_scheduled", "lost", "too_expensive")).toBe("moved");
      expect(await move("lost", "visit_scheduled")).toBe("NOT_FOUND");
    });
  });

  it.each([
    ["this database was never restored", { restored: false }],
    ["the entry comes from a copy of the database on a PC", { on: PC }],
    ["the client was erased after the last restore", { erasedAt: new Date(Date.now() + 3_600_000) }],
  ])("never erases a live client when %s: names them for a person to decide", async (_why, given) => {
    await inWorld(async (tx) => {
      const { clientId, store, later } = await broughtBack(tx, given);
      const order = await lostOrder(tx, clientId);
      const storage = new MemoryFileStorage();
      await storage.put(`${later}a.webp`, Uint8Array.of(1), "image/webp");
      store.objects.set(filesOffsiteKey(BUCKET, `${later}a.webp`), Buffer.alloc(300));

      const result = await repeat(tx, store, storage);
      expect(result).toMatchObject({ listed: 1, repeated: 0, openOrders: [], filesLeft: 0 });
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]).toContain(clientId);
      expect(result.problems[0]).toContain(order.label);
      expect(result.problems[0]).toContain("Nothing of theirs was changed");
      expect(await nameOf(tx, clientId)).toBe(PLANTED.name);
      expect(storage.files.size).toBe(1);
      expect(store.objects.has(filesOffsiteKey(BUCKET, `${later}a.webp`))).toBe(true);
      expect((await foldersToLeaveOut(tx, store, { env: SERVER })).folders).not.toContain(later);

      // The hourly job says the same, in its own words, once a day, and names no person.
      await personOf(tx, "owner");
      const hourly = clientFilesEraseJob(
        () => null,
        () => store,
        undefined,
        SERVER,
      );
      await quiet(async () => {
        for (let i = 0; i < 2; i += 1)
          await expect(run(hourly, tx)).rejects.toThrow(/live here, nothing was changed, a person decides/);
      });
      expect(await nameOf(tx, clientId)).toBe(PLANTED.name);
      const told = await alerts(tx);
      expect(new Set(told.map((t) => t.user_id)).size).toBe(told.length);
      expect(told.length).toBeGreaterThan(0);
      expect(told[0]!.ru).toContain("Ничего не стёрто, решить должны вы");
      expect(told[0]!.ru).not.toContain("repeat-erasures");
    });
  });

  it("stops loudly on a list that is missing, older than the backup, or lacks an erasure it had", async () => {
    await inWorld(async (tx) => {
      const { clientId, store } = await broughtBack(tx);
      const erased = await planted2(tx);
      const listed = new Map(store.objects);
      const problems = async () => (await repeat(tx, store)).problems;

      // Known here as listed, but not there: the bucket was emptied or replaced.
      store.objects.clear();
      const missing = await problems();
      expect(missing.some((p) => /list of erased clients is missing/.test(p))).toBe(true);
      expect(missing.some((p) => p.includes(erased) && /is not there now/.test(p))).toBe(true);
      expect(await nameOf(tx, clientId)).toBe(PLANTED.name);
      // Running it again does not make that go away.
      expect(await problems()).toEqual(missing);

      for (const [key, body] of listed) store.objects.set(key, body);
      await compared(tx, store, new Date(Date.now() - 24 * 3_600_000));
      const old = await problems();
      expect(old.some((p) => /older than this backup/.test(p))).toBe(true);
      expect(old.some((p) => p.includes(erased))).toBe(true);
      // What it does say is still done.
      expect(await nameOf(tx, clientId)).toBe("—");
    });
  });

  it("goes on past an entry that cannot be read or a client who cannot be erased, and still reports it", async () => {
    await inWorld(async (tx) => {
      const { clientId, store } = await broughtBack(tx);
      // The app's own login may not erase anyone.
      const refused = await repeatErasures(tx, store, null, byHand, { env: SERVER });
      expect(refused.repeated).toBe(0);
      expect(refused.problems).toEqual([
        `Client ${clientId} could not be erased again (a client is erased by the owner only)`,
      ]);
      const damaged = randomUUID();
      store.objects.set(`erasures/${damaged}.json`, Buffer.from("{"));
      store.objects.set("erasures/notes.txt", Buffer.from("x"));
      const result = await repeat(tx, store);
      expect(result).toMatchObject({ listed: 2, repeated: 1 });
      expect(result.problems).toHaveLength(2);
      expect(result.problems[0]).toContain(damaged);
      expect(result.problems[1]).toContain("erasures/notes.txt");
      expect(await nameOf(tx, clientId)).toBe("—");
    });
  });

  it("the hourly job fails while such a client is back, and the owner reads what to do", async () => {
    await inWorld(async (tx) => {
      await personOf(tx, "owner");
      const { store } = await broughtBack(tx);
      await quiet(async () => {
        const hourly = clientFilesEraseJob(
          () => null,
          () => store,
          undefined,
          SERVER,
        );
        await expect(run(hourly, tx)).rejects.toThrow(/1 erased client\(s\) are back.*repeat-erasures/);
        expect((await alerts(tx))[0]!.ru).toContain("repeat-erasures");
        await repeat(tx, store);
        await run(hourly, tx);
      });
    });
  });

  const alerts = (tx: DbExecutor) =>
    rows<{ user_id: string; ru: string }>(
      tx,
      sql`select user_id, texts->>'ru' as ru from notification_outbox where entity_id = 'client_files_erase,erased_but_live'`,
    );

  /** Another client, erased here before the backup and marked as put on the list. */
  async function planted2(tx: DbExecutor): Promise<string> {
    const [other] = await rows<{ id: string }>(
      tx,
      sql`insert into clients (name, phone_e164, city_id) select 'Outro Teste', '+5547900000077', id from cities order by id limit 1 returning id`,
    );
    await rows(tx, sql`update clients set deleted_at = now() where id = ${other!.id} returning id`);
    await rows(
      tx,
      sql`update client_erasures set offsite_erased_at = now(), offsite_files_erased = 0
          where client_id = ${other!.id} returning id`,
    );
    return other!.id;
  }
});

describe("the Pix QR codes of an erased client (C-30b)", () => {
  const TXID = "ERASEDQRC30B0000000000000001";

  async function withQr(tx: DbExecutor) {
    const clientId = await planted(tx);
    const order = await lostOrder(tx, clientId);
    const pix = new InterMockAdapter({ webhookSecret: "", store: createMemoryPixStore() });
    await pix.createCharge({ txid: TXID, amountCents: 7_000, expiresInSeconds: 86_400 });
    await rows(
      tx,
      sql`insert into pix_charges (order_id, txid, amount_cents, expires_at)
          values (${order.id}, ${TXID}, 7000, now() + interval '1 day') returning id`,
    );
    const status = async () =>
      (await rows<{ status: string }>(tx, sql`select status from pix_charges where txid = ${TXID}`))[0]!
        .status;
    return { clientId, order, pix, status };
  }

  it("are withdrawn at the bank and here, only once the client is erased", async () => {
    await inWorld(async (tx) => {
      const { clientId, order, pix, status } = await withQr(tx);
      const [{ n: others }] = (await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pix_charges where status = 'active' and txid <> ${TXID}`,
      )) as [{ n: number }];
      expect(await closeErasedCharges(tx, () => pix, job)).toEqual({ closed: 0, left: 0 });
      expect(await status()).toBe("active");

      await erase(tx, await personOf(tx, "owner"), { clientId });
      expect(await closeErasedCharges(tx, () => pix, job, clientId)).toEqual({ closed: 1, left: 0 });
      expect(await status()).toBe("cancelled");
      expect((await pix.getCharge(TXID)).state).toBe("cancelled");
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_type = 'pix_charge' order by seq desc limit 1`,
      );
      expect(journal!.summary_ru).toContain(order.label);
      expect(journal!.summary_ru).toContain("LGPD");
      expect(await closeErasedCharges(tx, () => pix, job)).toEqual({ closed: 0, left: 0 });
      const [after] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pix_charges where status = 'active'`,
      );
      expect(after!.n).toBe(others);
      expect(await leaks(tx)).toEqual([]);
    });
  });

  it("stay when the bank does not answer or says paid, and the hourly job is not failed by that", async () => {
    await inWorld(async (tx) => {
      const { clientId, pix, status } = await withQr(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      pix.simulatePayment({ txid: TXID });
      await quiet(async () => {
        await run(
          clientFilesEraseJob(
            () => null,
            () => null,
            () => pix,
          ),
          tx,
        );
        expect(await closeErasedCharges(tx, () => pix, job)).toEqual({ closed: 0, left: 1 });
        const broken = () => {
          throw new Error("Banco Inter is half configured");
        };
        expect(await closeErasedCharges(tx, broken, job)).toEqual({ closed: 0, left: 1 });
      });
      expect(await status()).toBe("active");
    });
  });
});
