import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { encryptedSize, plainSize } from "./age";
import {
  contentTypeOf,
  filesOffsiteKey,
  offsiteFileBuckets,
  planFilesCopy,
  restoreFilesFromOffsite,
} from "./files-offsite";
import { saveErasure } from "./erasure-list";
import { upload } from "./offsite";
import { MemoryOffsiteStore } from "./offsite-store";
import type { DecryptSession, FilesCryptoDriver } from "./types";

// B-36b part 3, docs/adr/0013-backups-offsite.md: the encrypted copy of the file storage.

const BUCKET = "casa-prumo-files";
const OWNER = { identity: `AGE-SECRET-KEY-1${"Q".repeat(58)}`, recipient: `age1${"q".repeat(58)}` };
const OTHER = { identity: `AGE-SECRET-KEY-1${"P".repeat(58)}`, recipient: `age1${"p".repeat(58)}` };
const HEADER = 184;

async function bytesOf(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

/**
 * age stand-in with age's sizes: the recipient in a 184-byte header, the plaintext, 16 bytes per
 * 64 KiB chunk. Decrypting with another key fails as age does.
 */
class FakeAge implements FilesCryptoDriver {
  closed = 0;

  encryptStream(input: Readable, recipient: string): Readable {
    return Readable.from(
      (async function* () {
        const plain = await bytesOf(input);
        const header = Buffer.alloc(HEADER);
        header.write(recipient);
        yield Buffer.concat([
          header,
          plain,
          Buffer.alloc(encryptedSize(plain.length) - HEADER - plain.length),
        ]);
      })(),
    );
  }

  async openDecrypt(identity: string): Promise<DecryptSession> {
    const publicKey = identity === OWNER.identity ? OWNER.recipient : OTHER.recipient;
    return {
      publicKey,
      decrypt: (ciphertext) =>
        Readable.from(
          (async function* () {
            const data = await bytesOf(ciphertext);
            if (data.subarray(0, publicKey.length).toString() !== publicKey)
              throw new Error("age -d failed: age: error: no identity matched any of the recipients");
            yield data.subarray(HEADER, HEADER + (plainSize(data.length) ?? 0));
          })(),
        ),
      close: async () => {
        this.closed += 1;
      },
    };
  }
}

/** The offsite copy of `files`, as `runFilesCopy` would leave it. */
async function copied(files: Record<string, Buffer>, recipient = OWNER.recipient, bucket = BUCKET) {
  const age = new FakeAge();
  const store = new MemoryOffsiteStore();
  for (const [key, body] of Object.entries(files))
    await store.put(
      filesOffsiteKey(bucket, key),
      age.encryptStream(Readable.from([body]), recipient),
      encryptedSize(body.length),
    );
  return store;
}

const PHOTO = Buffer.alloc(70_000, 7);
const PDF = Buffer.from("%PDF-1.7 quote");

describe("file copy plan", () => {
  it("copies what is not offsite, in key order, and skips folder markers", () => {
    const source = new Map([
      ["quotes/q1/f1.pdf", 300],
      ["jobs/j1/before/p1.webp", 70_000],
      ["jobs/", 0],
      ["jobs/j1/after/p2.webp", 50_000],
    ]);
    const remote = new Map([[filesOffsiteKey(BUCKET, "jobs/j1/after/p2.webp"), encryptedSize(50_000)]]);
    expect(planFilesCopy(source, remote, BUCKET)).toEqual({
      upload: [
        { key: "jobs/j1/before/p1.webp", size: 70_000 },
        { key: "quotes/q1/f1.pdf", size: 300 },
      ],
      present: 1,
      conflicts: [],
    });
  });

  it("never overwrites a copy of another size: a conflict", () => {
    const source = new Map([["quotes/q1/f1.pdf", 300]]);
    const remote = new Map([[filesOffsiteKey(BUCKET, "quotes/q1/f1.pdf"), encryptedSize(299)]]);
    expect(planFilesCopy(source, remote, BUCKET)).toMatchObject({
      upload: [],
      conflicts: ["quotes/q1/f1.pdf"],
    });
  });

  it("names objects files/<bucket>/<key>.age and restores them with a usable content type", () => {
    expect(filesOffsiteKey(BUCKET, "jobs/j1/before/p1.webp")).toBe(
      "files/casa-prumo-files/jobs/j1/before/p1.webp.age",
    );
    expect(contentTypeOf("jobs/j1/before/p1.webp")).toBe("image/webp");
    expect(contentTypeOf("quotes/q1/f1.PDF")).toBe("application/pdf");
    expect(contentTypeOf("exports/x")).toBe("application/octet-stream");
  });
});

describe("file restore", () => {
  it("decrypts every file into an empty bucket, then skips what is there", async () => {
    const store = await copied({ "jobs/j1/before/p1.webp": PHOTO, "quotes/q1/f1.pdf": PDF });
    const target = new MemoryOffsiteStore("memory/restore");
    const driver = new FakeAge();
    const options = { driver, store, target, identity: OWNER.identity };

    const first = await restoreFilesFromOffsite(options);
    expect(first).toMatchObject({ from: BUCKET, publicKey: OWNER.recipient, restored: 2, skipped: 0 });
    expect(first.bytes).toBe(PHOTO.length + PDF.length);
    expect(target.objects.get("jobs/j1/before/p1.webp")?.equals(PHOTO)).toBe(true);
    expect(target.objects.get("quotes/q1/f1.pdf")?.equals(PDF)).toBe(true);
    expect(target.contentTypes.get("quotes/q1/f1.pdf")).toBe("application/pdf");

    const second = await restoreFilesFromOffsite(options);
    expect(second).toMatchObject({ restored: 0, skipped: 2 });
    expect(target.puts).toBe(2);
    expect(driver.closed).toBe(2);
    // Nothing changes offsite.
    expect(store.deletes).toEqual([]);
  });

  it("fills in only the missing files of a bucket that has some", async () => {
    const store = await copied({ "jobs/j1/before/p1.webp": PHOTO, "quotes/q1/f1.pdf": PDF });
    const target = new MemoryOffsiteStore("memory/files");
    target.objects.set("quotes/q1/f1.pdf", PDF);
    const result = await restoreFilesFromOffsite({
      driver: new FakeAge(),
      store,
      target,
      identity: OWNER.identity,
    });
    expect(result).toMatchObject({ restored: 1, skipped: 1 });
  });

  it("leaves out the files of clients on the list of erasures (LGPD, C-30b)", async () => {
    const id = (n: number) => `01a2b934-365a-73a5-b7db-00000000000${n}`;
    const gone = `jobs/${id(2)}/before/p1.webp`;
    const store = await copied({ [gone]: PHOTO, "quotes/q1/f1.pdf": PDF });
    await saveErasure(store, { clientId: id(1), erasedAt: new Date(), folders: [`jobs/${id(2)}/`] });
    const target = new MemoryOffsiteStore("memory/files");
    const options = { driver: new FakeAge(), store, target, identity: OWNER.identity };
    expect(await restoreFilesFromOffsite(options)).toMatchObject({ restored: 1, skipped: 0, erased: 1 });
    expect([...target.objects.keys()]).toEqual(["quotes/q1/f1.pdf"]);

    // A list that cannot be read stops the restore before anything is written.
    store.objects.set(`erasures/${id(3)}.json`, Buffer.from("{"));
    const other = new MemoryOffsiteStore("memory/other");
    await expect(restoreFilesFromOffsite({ ...options, target: other })).rejects.toThrow(/cannot be read/);
    expect(other.puts).toBe(0);
  });

  it("refuses before writing anything when a file of the same name differs (never overwrites)", async () => {
    const store = await copied({ "jobs/j1/before/p1.webp": PHOTO, "quotes/q1/f1.pdf": PDF });
    const target = new MemoryOffsiteStore("memory/files");
    target.objects.set("quotes/q1/f1.pdf", Buffer.from("other"));
    const driver = new FakeAge();
    await expect(
      restoreFilesFromOffsite({ driver, store, target, identity: OWNER.identity }),
    ).rejects.toThrow(/1 file\(s\) of the same name but another size .*nothing was written/);
    expect(target.puts).toBe(0);
    expect(target.objects.get("quotes/q1/f1.pdf")?.toString()).toBe("other");
  });

  it("says so when the key is not the one the files were encrypted to, and removes the key", async () => {
    const store = await copied({ "quotes/q1/f1.pdf": PDF });
    const target = new MemoryOffsiteStore("memory/files");
    const driver = new FakeAge();
    await expect(
      restoreFilesFromOffsite({ driver, store, target, identity: OTHER.identity }),
    ).rejects.toThrow(/does not open the offsite files/);
    expect(target.objects.size).toBe(0);
    expect(driver.closed).toBe(1);
  });

  it("asks which copy when the bucket holds files of two storage buckets", async () => {
    const store = await copied({ "quotes/q1/f1.pdf": PDF });
    const second = await copied({ "a.pdf": PDF }, OWNER.recipient, "casa-prumo-files-old");
    for (const [key, body] of second.objects) store.objects.set(key, body);
    expect(await offsiteFileBuckets(store)).toEqual(["casa-prumo-files", "casa-prumo-files-old"]);
    const options = {
      driver: new FakeAge(),
      store,
      target: new MemoryOffsiteStore(),
      identity: OWNER.identity,
    };
    await expect(restoreFilesFromOffsite(options)).rejects.toThrow(/pick one with --from/);
    expect(await restoreFilesFromOffsite({ ...options, from: "casa-prumo-files-old" })).toMatchObject({
      restored: 1,
    });
  });

  it("refuses an object that is not an age file of a possible size", async () => {
    const store = await copied({ "quotes/q1/f1.pdf": PDF });
    store.objects.set("files/casa-prumo-files/notes.txt", Buffer.from("plain"));
    await expect(
      restoreFilesFromOffsite({
        driver: new FakeAge(),
        store,
        target: new MemoryOffsiteStore(),
        identity: OWNER.identity,
      }),
    ).rejects.toThrow(/Unexpected object/);
  });
});

describe("upload", () => {
  it("aborts the request and fails with the stream's error when the stream fails on the way", async () => {
    // Like the S3 client: it does not listen for errors on the body and waits for more bytes
    // until the request is aborted.
    class WaitingStore extends MemoryOffsiteStore {
      async put(_key: string, _body: Readable, _length: number, signal?: AbortSignal): Promise<void> {
        await new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("Request aborted"))),
        );
      }
    }
    const body = new Readable({ read() {} });
    const done = upload(new WaitingStore(), "k", body, 10);
    body.destroy(new Error("age -d failed: age: error: no identity matched any of the recipients"));
    await expect(done).rejects.toThrow(/no identity matched/);
  });
});
