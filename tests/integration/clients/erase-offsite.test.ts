import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { systemContext, withAudit, type DbExecutor } from "@/server/audit";
import {
  encryptedSize,
  filesOffsiteKey,
  MemoryOffsiteStore,
  runFilesCopy,
  savedErasures,
  saveErasure,
  type DecryptSession,
  type FilesCryptoDriver,
} from "@/server/backups";
import { closeErasedCharges } from "@/server/clients/erase-charges";
import { eraseOffsiteCopies, repeatErasures } from "@/server/clients/erase-offsite";
import { MemoryFileStorage } from "@/server/files";
import { clientErasuresOffsiteJob } from "@/server/jobs/client-erasures-offsite";
import { clientFilesEraseJob } from "@/server/jobs/client-files";
import { moveOrder, MoveError } from "@/server/orders/moves";
import { createMemoryPixStore, InterMockAdapter } from "@/server/payments/mock-adapter";
import { asOwner, inWorld } from "../installer/world";
import { contextOf, erase, foldersOf, leaks, personOf, planted, rows } from "./erasure-world";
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
const job = systemContext("job");
const byHand = systemContext("system");

/** "Encryption" pads each file to its real age size. */
class FakeAge implements FilesCryptoDriver {
  encryptStream(input: Readable): Readable {
    return Readable.from(
      (async function* () {
        let size = 0;
        for await (const chunk of input) size += (chunk as Buffer).length;
        yield Buffer.alloc(encryptedSize(size));
      })(),
    );
  }
  async openDecrypt(): Promise<DecryptSession> {
    throw new Error("not used here");
  }
}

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
        expect(await marks(tx, clientId)).toEqual({ files: false, offsite: false, copies: null });
        await run(
          clientErasuresOffsiteJob(() => store),
          tx,
        );
      });
      expect(await marks(tx, clientId)).toEqual({
        files: false,
        offsite: true,
        copies: folders.length * 2,
      });
      expect([...store.objects.keys()].sort()).toEqual(
        [
          `erasures/${clientId}.json`,
          filesOffsiteKey(BUCKET, other),
          filesOffsiteKey("casa-prumo-files-old", other),
          "pg/7449/wal_005/x.age",
        ].sort(),
      );
      const [entry] = await savedErasures(store);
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
      expect(await eraseOffsiteCopies(tx, store, job)).toEqual({ done: 0, files: 0, failed: 0 });
      expect(list).not.toHaveBeenCalled();
    });
  });

  it("waits for the next run when the bucket refuses, and the log names the id only", async () => {
    await inWorld(async (tx) => {
      const clientId = await planted(tx);
      await erase(tx, await personOf(tx, "owner"), { clientId });
      const [folder] = await foldersOf(tx, clientId);
      const store = new MemoryOffsiteStore();
      store.objects.set(filesOffsiteKey(BUCKET, `${folder}a.webp`), Buffer.alloc(300));
      const down = vi.spyOn(store, "delete").mockRejectedValue(new Error(`AccessDenied ${folder}`));
      await quiet(async (logged) => {
        await expect(
          run(
            clientErasuresOffsiteJob(() => store),
            tx,
          ),
        ).rejects.toThrow(/not done offsite yet/);
        expect(logged()).not.toContain(folder);
        // The list was written first: a restore right now would already erase the client again.
        expect((await savedErasures(store)).map((e) => e.clientId)).toEqual([clientId]);
        expect(await marks(tx, clientId)).toMatchObject({ offsite: false });
        down.mockRestore();
        await run(
          clientErasuresOffsiteJob(() => store),
          tx,
        );
      });
      expect(await marks(tx, clientId)).toMatchObject({ offsite: true, copies: 1 });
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
      expect(await runFilesCopy(tx, options)).toMatchObject({ state: "ok", uploaded: 1, erased: 1 });
      expect([...store.objects.keys()]).toEqual([filesOffsiteKey(BUCKET, other)]);

      // Left over from anywhere, in the storage and offsite: neither copied nor kept.
      source.objects.set(`${folder}3.webp`, Buffer.alloc(1_000));
      store.objects.set(filesOffsiteKey(BUCKET, `${folder}4.webp`), Buffer.alloc(300));
      expect(await runFilesCopy(tx, options)).toMatchObject({ uploaded: 0, present: 1, erased: 1 });
      expect([...store.objects.keys()]).toEqual([filesOffsiteKey(BUCKET, other)]);
    });
  });
});

describe("a restore from a backup older than an erasure (C-30b)", () => {
  /** The client as the old backup has them, and the list as it was written when they were erased. */
  async function broughtBack(tx: DbExecutor) {
    const clientId = await planted(tx);
    const store = new MemoryOffsiteStore();
    const erasedAt = new Date("2026-12-20T12:00:00Z");
    // A visit planned after the backup: this database does not know its folder.
    const later = `jobs/${randomUUID()}/`;
    await saveErasure(store, { clientId, erasedAt, folders: [later] });
    return { clientId, store, erasedAt, later };
  }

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
      await saveErasure(store, { clientId: unknown.clientId, erasedAt, folders: [unknown.folder] });
      const storage = new MemoryFileStorage();
      const kept = `jobs/${randomUUID()}/a.webp`;
      for (const key of [`${later}a.webp`, `${unknown.folder}a.pdf`, kept]) {
        await storage.put(key, Uint8Array.of(1), "image/webp");
        store.objects.set(filesOffsiteKey(BUCKET, key), Buffer.alloc(300));
      }

      const result = await asOwner(tx, () => repeatErasures(tx, store, storage, byHand));
      expect(result).toEqual({ listed: 2, repeated: 1, openOrders: [order.label], filesLeft: 0 });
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
      const again = (await savedErasures(store)).find((e) => e.clientId === clientId);
      expect(again).toMatchObject({ erasedAt });
      expect(again!.folders).toContain(later);
      const [journal] = await rows<{ summary_ru: string }>(
        tx,
        sql`select summary_ru from audit_events where entity_id = ${clientId} and summary_ru like '%повторно%'`,
      );
      expect(journal!.summary_ru).toContain(order.label);
      // A second run changes nothing.
      expect(await asOwner(tx, () => repeatErasures(tx, store, storage, byHand))).toEqual({
        listed: 2,
        repeated: 0,
        openOrders: [],
        filesLeft: 0,
      });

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

  it("does nothing on a list that cannot be read, and the app's own login cannot repeat", async () => {
    await inWorld(async (tx) => {
      const { clientId, store } = await broughtBack(tx);
      await expect(
        tx.transaction((inner) => repeatErasures(inner, store, null, byHand)),
      ).rejects.toMatchObject({ cause: { message: "a client is erased by the owner only" } });
      store.objects.set(`erasures/${randomUUID()}.json`, Buffer.from("{"));
      await expect(asOwner(tx, () => repeatErasures(tx, store, null, byHand))).rejects.toThrow(
        /cannot be read/,
      );
      const [client] = await rows(tx, sql`select name from clients where id = ${clientId}`);
      expect(client).toEqual({ name: PLANTED.name });
    });
  });

  it("the hourly job fails while such a client is back, so the owner hears about it", async () => {
    await inWorld(async (tx) => {
      const { store } = await broughtBack(tx);
      await quiet(async () => {
        const hourly = clientFilesEraseJob(
          () => null,
          () => store,
        );
        await expect(run(hourly, tx)).rejects.toThrow(/1 erased client\(s\) are back.*repeat-erasures/);
        await asOwner(tx, () => repeatErasures(tx, store, null, byHand));
        await run(hourly, tx);
      });
    });
  });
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
