import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { encryptedSize, identityLine, keyFileText, plainSize } from "./age";
import { BackupConfigError, readOffsiteSettings, readOffsiteState } from "./config";
import { offsiteKey, planOffsiteCopy, restoreFromOffsite } from "./offsite";
import { MemoryOffsiteStore } from "./offsite-store";
import type { LocalFile, OffsiteDriver, RestoreSession } from "./types";
import { isBackupFilePath } from "./walg";

// B-36b, docs/adr/0013-backups-offsite.md.

const RECIPIENT = "age1l639uf2uvq7h6mfzth0krcgawpy4n3cq5ezk924wzwg6qgnuhp5qrul8rz";
const IDENTITY = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;
const SYSTEM = "7719720271917760547";
const BASE = "base_000000010000000000000003";

describe("age sizes", () => {
  it("match what age v1 writes for one X25519 recipient (measured with age 1.1.1 and 1.3.2)", () => {
    // [plaintext, ciphertext] pairs measured with `age -r age1… | wc -c`.
    for (const [plain, encrypted] of [
      [0, 200],
      [1, 201],
      [65_536, 65_736],
      [65_537, 65_753],
      [100_000, 100_216],
      [200_000, 200_248],
    ])
      expect(encryptedSize(plain)).toBe(encrypted);
  });

  it("can be turned back into the plaintext size, and impossible sizes are refused", () => {
    for (const plain of [0, 1, 65_535, 65_536, 65_537, 131_072, 16_777_216, 1_073_741_823])
      expect(plainSize(encryptedSize(plain))).toBe(plain);
    expect(plainSize(199)).toBeNull();
    expect(plainSize(0)).toBeNull();
    // Between 65 552 and 65 568 bytes of payload no plaintext fits (a second chunk adds a tag).
    expect(plainSize(184 + 65_552 + 1)).toBeNull();
    expect(() => encryptedSize(-1)).toThrow();
  });
});

describe("the owner's key file", () => {
  it("reads the one private key line of an age-keygen file", () => {
    const file = `# created: 2026-12-16T02:00:00Z\r\n# public key: ${RECIPIENT}\r\n${IDENTITY}\r\n`;
    expect(identityLine(file)).toBe(IDENTITY);
  });

  it("reads a key file saved by PowerShell or Notepad on Windows", () => {
    const file = `# public key: ${RECIPIENT}\r\nPublic key: ${RECIPIENT}\r\n${IDENTITY}\r\n`;
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(file, "utf16le")]);
    const utf16be = Buffer.from(utf16);
    utf16be.swap16();
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(file)]);
    for (const bytes of [utf16, utf16be, utf8Bom, Buffer.from(file)])
      expect(identityLine(keyFileText(bytes))).toBe(IDENTITY);
  });

  it("refuses anything else without repeating the file", () => {
    expect(() => identityLine(RECIPIENT)).toThrow(/AGE-SECRET-KEY-1/);
    expect(() => identityLine(`${IDENTITY}\n${IDENTITY}`)).toThrow(/exactly one/);
    try {
      identityLine("AGE-SECRET-KEY-1SHORT");
    } catch (error) {
      expect((error as Error).message).not.toContain("SHORT");
    }
  });
});

describe("offsite variables", () => {
  const full = {
    BACKUP_S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
    BACKUP_S3_BUCKET: "casa-prumo-backups",
    BACKUP_S3_ACCESS_KEY_ID: "key-id",
    BACKUP_S3_SECRET_ACCESS_KEY: "secret",
    BACKUP_AGE_RECIPIENT: RECIPIENT,
  };

  it("is off when empty and on when complete, without keys in the state", () => {
    expect(readOffsiteState({})).toEqual({ state: "off" });
    expect(readOffsiteSettings({})).toBeNull();
    const state = readOffsiteState(full);
    expect(state).toEqual({
      state: "on",
      host: "s3.us-west-004.backblazeb2.com",
      bucket: "casa-prumo-backups",
    });
    expect(JSON.stringify(state)).not.toContain("secret");
  });

  it("takes the region from a Backblaze B2 endpoint, else BACKUP_S3_REGION, else us-east-1", () => {
    expect(readOffsiteSettings(full)?.region).toBe("us-west-004");
    expect(readOffsiteSettings({ ...full, BACKUP_S3_REGION: "eu-central-003" })?.region).toBe(
      "eu-central-003",
    );
    expect(
      readOffsiteSettings({ ...full, BACKUP_S3_ENDPOINT: "https://abc.r2.cloudflarestorage.com" })?.region,
    ).toBe("us-east-1");
  });

  it("allows plain http only to this machine (tests)", () => {
    expect(readOffsiteSettings({ ...full, BACKUP_S3_ENDPOINT: "http://127.0.0.1:8333" })?.endpoint).toBe(
      "http://127.0.0.1:8333",
    );
    expect(() => readOffsiteSettings({ ...full, BACKUP_S3_ENDPOINT: "http://s3.example" })).toThrow(/https/);
    expect(() => readOffsiteSettings({ ...full, BACKUP_S3_ENDPOINT: "not a url" })).toThrow(/https/);
  });

  it("refuses a half set-up and a missing, wrong or private age key, naming what to fix", () => {
    expect(() => readOffsiteState({ BACKUP_S3_BUCKET: "x" })).toThrow(BackupConfigError);
    expect(() => readOffsiteState({ BACKUP_S3_BUCKET: "x" })).toThrow(
      /BACKUP_S3_ENDPOINT, BACKUP_S3_ACCESS_KEY_ID/,
    );
    expect(() => readOffsiteState({ BACKUP_AGE_RECIPIENT: RECIPIENT })).toThrow(/BACKUP_S3_\*/);
    expect(() => readOffsiteState({ ...full, BACKUP_AGE_RECIPIENT: " " })).toThrow(/BACKUP_AGE_RECIPIENT/);
    expect(() => readOffsiteState({ ...full, BACKUP_AGE_RECIPIENT: "age1example" })).toThrow(/age1/);
    const leaked = () => readOffsiteState({ ...full, BACKUP_AGE_RECIPIENT: IDENTITY.toLowerCase() });
    expect(leaked).toThrow(/PRIVATE/);
    expect(leaked).not.toThrow(new RegExp(IDENTITY.slice(16, 40), "i"));
  });

  it("needs only the bucket for a restore", () => {
    const bucketOnly = { ...full, BACKUP_AGE_RECIPIENT: undefined };
    expect(() => readOffsiteSettings(bucketOnly)).toThrow(/BACKUP_AGE_RECIPIENT/);
    expect(readOffsiteSettings(bucketOnly, { forRestore: true })?.recipient).toBe("");
  });
});

describe("backup file paths", () => {
  it("accept WAL-G's store and nothing that could leave the folder", () => {
    expect(isBackupFilePath("wal_005/000000010000000000000003.lz4")).toBe(true);
    expect(isBackupFilePath(`basebackups_005/${BASE}/tar_partitions/part_001.tar.lz4`)).toBe(true);
    expect(isBackupFilePath("wal_005/../../etc/passwd")).toBe(false);
    expect(isBackupFilePath("wal_005/./x")).toBe(false);
    expect(isBackupFilePath("wal_005/a b")).toBe(false);
    expect(isBackupFilePath("other/x")).toBe(false);
    expect(isBackupFilePath("/backups/pg/wal_005/x")).toBe(false);
    expect(isBackupFilePath("wal_005")).toBe(false);
  });
});

describe("what the offsite copy uploads", () => {
  const sentinel = `basebackups_005/${BASE}_backup_stop_sentinel.json`;
  const part = `basebackups_005/${BASE}/tar_partitions/part_001.tar.lz4`;
  const meta = `basebackups_005/${BASE}/metadata.json`;
  const wal = "wal_005/000000010000000000000003.lz4";
  const local: LocalFile[] = [
    { path: sentinel, size: 900 },
    { path: part, size: 6_000_000 },
    { path: meta, size: 700 },
    { path: wal, size: 70_000 },
    { path: "wal_005/000000010000000000000004.lz4.tmp.20261216T021737Z-0a1b2c3d", size: 10 },
    { path: "basebackups_005/base_000000010000000000000006/tar_partitions/part_001.tar.lz4", size: 5 },
    { path: "something/else", size: 1 },
  ];

  it("sends WAL first and each backup's sentinel last, skips temporary files and unfinished backups", () => {
    const plan = planOffsiteCopy(local, new Map(), SYSTEM);
    expect(plan.upload.map((f) => f.path)).toEqual([wal, meta, part, sentinel]);
    expect(plan.waiting).toEqual(["base_000000010000000000000006"]);
    expect(plan.completes).toEqual([BASE]);
    expect(plan.present).toBe(0);
    expect(offsiteKey(SYSTEM, wal)).toBe(`pg/${SYSTEM}/${wal}.age`);
  });

  it("skips files already offsite with the encrypted size and never overwrites another size", () => {
    const remote = new Map([
      [offsiteKey(SYSTEM, wal), encryptedSize(70_000)],
      [offsiteKey(SYSTEM, meta), encryptedSize(700)],
      [offsiteKey(SYSTEM, part), 12],
    ]);
    const plan = planOffsiteCopy(local, remote, SYSTEM);
    // Not even the sentinel: with it the backup would count as complete offsite.
    expect(plan.upload).toEqual([]);
    expect(plan.completes).toEqual([]);
    expect(plan.present).toBe(2);
    expect(plan.conflicts).toEqual([part]);
  });

  it("sends everything else when a file clashes, and tells two histories of one size apart", () => {
    const history = "wal_005/00000002.history.lz4";
    const uploaded = new Date("2026-12-28T18:30:00Z");
    const key = offsiteKey(SYSTEM, history);
    const remote = new Map([
      [offsiteKey(SYSTEM, wal), 12],
      [key, encryptedSize(60)],
    ]);
    const at = (modifiedAt: string) => [
      ...local,
      { path: history, size: 60, modifiedAt: new Date(modifiedAt) },
    ];
    const same = planOffsiteCopy(at("2026-12-28T18:29:00Z"), remote, SYSTEM, new Map([[key, uploaded]]));
    expect(same.conflicts).toEqual([wal]);
    expect(same.upload.map((f) => f.path)).toEqual([meta, part, sentinel]);
    // Written here hours after the one offsite: another restore's history under the same number.
    const other = planOffsiteCopy(at("2026-12-28T21:00:00Z"), remote, SYSTEM, new Map([[key, uploaded]]));
    expect(other.conflicts).toEqual([history, wal].sort());
  });

  it("keeps the copies of two databases apart (a new server starts a new folder)", () => {
    const remote = new Map([[offsiteKey("1111", wal), encryptedSize(70_000)]]);
    expect(planOffsiteCopy(local, remote, SYSTEM).upload).toHaveLength(4);
  });
});

/** A stand-in for age: "encrypts" by padding to the real encrypted size, "decrypts" by cutting back. */
class FakeOffsiteDriver implements OffsiteDriver {
  readonly prefix = "/backups/pg";
  readonly folders = new Map<string, Map<string, Buffer>>();
  keyPresent = false;

  async systemIdentifier() {
    return SYSTEM;
  }
  async listFiles(root: string) {
    return [...(this.folders.get(root) ?? new Map()).entries()].map(([path, body]) => ({
      path,
      size: body.length,
    }));
  }
  encrypt(path: string): Readable {
    const body = this.folders.get(this.prefix)!.get(path)!;
    return Readable.from([Buffer.concat([body, Buffer.alloc(encryptedSize(body.length) - body.length)])]);
  }
  async openRestore(identity: string): Promise<RestoreSession> {
    expect(identity).toBe(IDENTITY);
    this.keyPresent = true;
    return {
      publicKey: RECIPIENT,
      write: async (root, path, ciphertext) => {
        const chunks: Buffer[] = [];
        for await (const chunk of ciphertext) chunks.push(Buffer.from(chunk as Uint8Array));
        const data = Buffer.concat(chunks);
        if (!this.folders.has(root)) this.folders.set(root, new Map());
        this.folders.get(root)!.set(path, data.subarray(0, plainSize(data.length)!));
      },
      close: async () => {
        this.keyPresent = false;
      },
    };
  }
  async manifestAt(): Promise<string[]> {
    return [];
  }
}

describe("restore from the offsite copy", () => {
  async function filled() {
    const driver = new FakeOffsiteDriver();
    const files = new Map<string, Buffer>([
      ["wal_005/000000010000000000000003.lz4", Buffer.from("wal".repeat(30_000))],
      [`basebackups_005/${BASE}/tar_partitions/part_001.tar.lz4`, Buffer.from("data".repeat(50_000))],
      [`basebackups_005/${BASE}_backup_stop_sentinel.json`, Buffer.from("{}")],
    ]);
    driver.folders.set("/backups/pg", files);
    const store = new MemoryOffsiteStore();
    for (const file of planOffsiteCopy(await driver.listFiles("/backups/pg"), new Map(), SYSTEM).upload)
      await store.put(offsiteKey(SYSTEM, file.path), driver.encrypt(file.path), encryptedSize(file.size));
    return { driver, store, files };
  }

  it("gets every file back, removes the key, and a second run skips what is already there", async () => {
    const { driver, store, files } = await filled();
    const result = await restoreFromOffsite({ driver, store, identity: IDENTITY });
    expect(result).toMatchObject({
      systemId: SYSTEM,
      root: "/backups/offsite-restore",
      restored: 3,
      skipped: 0,
      backups: [BASE],
    });
    expect(driver.folders.get("/backups/offsite-restore")).toEqual(files);
    expect(driver.keyPresent).toBe(false);
    const again = await restoreFromOffsite({ driver, store, identity: IDENTITY });
    expect(again).toMatchObject({ restored: 0, skipped: 3 });
  });

  it("never writes into the live store, and asks which database when there are two", async () => {
    const { driver, store } = await filled();
    await expect(
      restoreFromOffsite({ driver, store, identity: IDENTITY, root: "/backups/pg" }),
    ).rejects.toThrow(/live/);
    await store.put("pg/1111/wal_005/x.age", Readable.from([Buffer.alloc(200)]), 200);
    await expect(restoreFromOffsite({ driver, store, identity: IDENTITY })).rejects.toThrow(/pick one/);
    await expect(restoreFromOffsite({ driver, store, identity: IDENTITY, systemId: "2222" })).rejects.toThrow(
      /No backups of database 2222/,
    );
    const one = await restoreFromOffsite({ driver, store, identity: IDENTITY, systemId: SYSTEM });
    expect(one.restored).toBe(3);
  });

  it("refuses a folder that already holds files of another backup, without touching them", async () => {
    const { driver, store } = await filled();
    const other = new Map([["wal_005/0000000100000000000000AA.lz4", Buffer.from("other database")]]);
    driver.folders.set("/backups/offsite-restore", new Map(other));
    await expect(restoreFromOffsite({ driver, store, identity: IDENTITY })).rejects.toThrow(
      /not in this offsite copy.*empty folder/,
    );
    expect(driver.folders.get("/backups/offsite-restore")).toEqual(other);
    expect(driver.keyPresent).toBe(false);
  });

  it("refuses objects it does not expect instead of writing them anywhere", async () => {
    const { driver, store } = await filled();
    await store.put(`pg/${SYSTEM}/wal_005/..%2Fx.age`, Readable.from([Buffer.alloc(200)]), 200);
    await expect(restoreFromOffsite({ driver, store, identity: IDENTITY })).rejects.toThrow(
      /Unexpected object/,
    );
    expect(driver.keyPresent).toBe(false);
  });
});
