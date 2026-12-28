/**
 * The offsite bucket (B-36b, docs/adr/0013-backups-offsite.md): any S3-compatible store at another
 * provider than the server (Backblaze B2 planned; the local SeaweedFS in tests). It only ever
 * receives age-encrypted bytes, except the list of erased clients, which holds random ids only
 * (`erasure-list.ts`); this module neither encrypts nor decrypts. The copy never overwrites here.
 * Deleting is for retention (B-36b part 2b, `retention.ts`) and for the files of erased clients (C-30b).
 */
import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";
import type { OffsiteSettings } from "./config";

export interface OffsiteStore {
  /** Shown in `backup_runs.location`, e.g. `s3.us-west-004.backblazeb2.com/casa-prumo-backups`. */
  readonly label: string;
  /** Every object under `prefix` (key → size in bytes). */
  list(prefix: string, signal?: AbortSignal): Promise<Map<string, number>>;
  /** When the objects under `prefix` were uploaded, for those the store says it of. */
  uploadedAt(prefix: string, signal?: AbortSignal): Promise<Map<string, Date>>;
  /** The "folders" right under `prefix` (keys up to the next `/`), e.g. `pg/7449…/`. */
  folders(prefix: string, signal?: AbortSignal): Promise<string[]>;
  /**
   * Uploads exactly `length` bytes from `body`; fails (and stores nothing) when the stream errors.
   * `contentType` only for a file restored into the app's storage; offsite it is always binary.
   */
  put(key: string, body: Readable, length: number, signal?: AbortSignal, contentType?: string): Promise<void>;
  /** The object's bytes as a stream. */
  get(key: string, signal?: AbortSignal): Promise<Readable>;
  /** Deletes the objects one by one, in the order given (retention, erased clients). */
  delete(keys: readonly string[], signal?: AbortSignal): Promise<void>;
}

/** The offsite bucket through the S3 API (`@aws-sdk/client-s3`, already used for files). */
export class S3OffsiteStore implements OffsiteStore {
  readonly label: string;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(settings: OffsiteSettings) {
    this.bucket = settings.bucket;
    this.label = `${settings.host}/${settings.bucket}`;
    this.client = new S3Client({
      endpoint: settings.endpoint,
      region: settings.region,
      // Path-style addressing works with B2, R2 and SeaweedFS alike.
      forcePathStyle: true,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      // Not every S3-compatible store speaks the newer checksum headers (as in files/storage.ts);
      // age authenticates every chunk, so a damaged file fails to decrypt instead.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      maxAttempts: 3,
    });
  }

  private async pages(
    prefix: string,
    delimiter: string | undefined,
    signal?: AbortSignal,
  ): Promise<ListObjectsV2CommandOutput[]> {
    const pages: ListObjectsV2CommandOutput[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          Delimiter: delimiter,
          ContinuationToken: token,
        }),
        { abortSignal: signal },
      );
      pages.push(page);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return pages;
  }

  async list(prefix: string, signal?: AbortSignal): Promise<Map<string, number>> {
    const objects = new Map<string, number>();
    for (const page of await this.pages(prefix, undefined, signal))
      for (const item of page.Contents ?? []) if (item.Key) objects.set(item.Key, item.Size ?? 0);
    return objects;
  }

  async uploadedAt(prefix: string, signal?: AbortSignal): Promise<Map<string, Date>> {
    const times = new Map<string, Date>();
    for (const page of await this.pages(prefix, undefined, signal))
      for (const item of page.Contents ?? [])
        if (item.Key && item.LastModified) times.set(item.Key, item.LastModified);
    return times;
  }

  async folders(prefix: string, signal?: AbortSignal): Promise<string[]> {
    const found: string[] = [];
    for (const page of await this.pages(prefix, "/", signal))
      for (const item of page.CommonPrefixes ?? []) if (item.Prefix) found.push(item.Prefix);
    return found.sort();
  }

  async put(
    key: string,
    body: Readable,
    length: number,
    signal?: AbortSignal,
    contentType = "application/octet-stream",
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentLength: length,
        ContentType: contentType,
      }),
      { abortSignal: signal },
    );
  }

  async get(key: string, signal?: AbortSignal): Promise<Readable> {
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      abortSignal: signal,
    });
    if (!result.Body) throw new Error(`Offsite object ${key} has no body`);
    return result.Body as Readable;
  }

  async delete(keys: readonly string[], signal?: AbortSignal): Promise<void> {
    // One call per object, in order: a sentinel goes before its backup's files, so a stopped run
    // never leaves a backup listed with files missing. (DeleteObjects needs a checksum header
    // that not every S3-compatible store accepts; deletes are free at B2.)
    for (const key of keys)
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }), {
        abortSignal: signal,
      });
  }
}

/** Objects kept in memory: unit and integration tests. */
export class MemoryOffsiteStore implements OffsiteStore {
  readonly objects = new Map<string, Buffer>();
  readonly contentTypes = new Map<string, string>();
  /** Set by a test that needs upload times. */
  readonly times = new Map<string, Date>();
  puts = 0;

  readonly label: string;

  constructor(label = "memory/test-bucket") {
    this.label = label;
  }

  async list(prefix: string): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (const [key, body] of this.objects) if (key.startsWith(prefix)) found.set(key, body.length);
    return found;
  }

  async uploadedAt(prefix: string): Promise<Map<string, Date>> {
    return new Map([...this.times].filter(([key]) => key.startsWith(prefix) && this.objects.has(key)));
  }

  async folders(prefix: string): Promise<string[]> {
    const found = new Set<string>();
    for (const key of this.objects.keys()) {
      if (!key.startsWith(prefix)) continue;
      const slash = key.indexOf("/", prefix.length);
      if (slash >= 0) found.add(key.slice(0, slash + 1));
    }
    return [...found].sort();
  }

  async put(
    key: string,
    body: Readable,
    length: number,
    _signal?: AbortSignal,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
    const data = Buffer.concat(chunks);
    if (data.length !== length) throw new Error(`Upload of ${key}: ${data.length} bytes, expected ${length}`);
    this.puts += 1;
    this.objects.set(key, data);
    this.contentTypes.set(key, contentType);
  }

  async get(key: string): Promise<Readable> {
    const body = this.objects.get(key);
    if (!body) throw new Error(`NoSuchKey: ${key}`);
    return Readable.from([body]);
  }

  deletes: string[] = [];

  async delete(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      this.deletes.push(key);
      this.objects.delete(key);
    }
  }
}
