/**
 * The S3 file storage (docs/adr/0004-object-storage.md, docs/BACKEND.md §10):
 * a private bucket the app reaches only through the S3 API, so SeaweedFS
 * (local and the server) can be swapped for another S3-compatible store by
 * changing environment variables. Services take a `FileStorage`, so tests
 * use the in-memory one.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface FileStorage {
  /** Stores `body` under `key` (overwrites; keys are new uuids in practice). */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** The file's bytes, or null when the key holds nothing. */
  get(key: string): Promise<Uint8Array | null>;
  /** Every key under `prefix` (a folder, ending in `/`). Only the LGPD erasure reads it (C-30). */
  list(prefix: string): Promise<string[]>;
  /** Removes one file for good; a key that holds nothing is fine. Only the LGPD erasure deletes (C-30). */
  delete(key: string): Promise<void>;
}

export class FileStorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileStorageConfigError";
  }
}

type Env = Record<string, string | undefined>;

const REQUIRED = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;

export interface S3Settings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/**
 * The storage settings from the environment (`.env.example`, "File storage"),
 * or null when none of them is set. Some set and some empty is a mistake that
 * names the empty ones rather than writing files nowhere.
 */
export function s3SettingsFromEnv(env: Env = process.env): S3Settings | null {
  const value = (key: string) => env[key]?.trim() ?? "";
  const missing = REQUIRED.filter((key) => !value(key));
  if (missing.length === REQUIRED.length) return null;
  if (missing.length > 0)
    throw new FileStorageConfigError(`File storage is half set up: ${missing.join(", ")} empty in .env`);
  let endpoint: URL;
  try {
    endpoint = new URL(value("S3_ENDPOINT"));
  } catch {
    throw new FileStorageConfigError("S3_ENDPOINT is not an address like http://127.0.0.1:8333");
  }
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:")
    throw new FileStorageConfigError("S3_ENDPOINT must start with http:// or https://");
  return {
    endpoint: value("S3_ENDPOINT"),
    region: value("S3_REGION") || "us-east-1",
    bucket: value("S3_BUCKET"),
    accessKeyId: value("S3_ACCESS_KEY_ID"),
    secretAccessKey: value("S3_SECRET_ACCESS_KEY"),
    forcePathStyle: value("S3_FORCE_PATH_STYLE") !== "false",
  };
}

/** The bucket through the S3 API (`@aws-sdk/client-s3`). */
export class S3FileStorage implements FileStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(settings: S3Settings) {
    this.bucket = settings.bucket;
    this.client = new S3Client({
      endpoint: settings.endpoint,
      region: settings.region,
      forcePathStyle: settings.forcePathStyle,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      // SeaweedFS and other S3-compatible stores do not all speak the newer checksum headers.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return result.Body ? await result.Body.transformToByteArray() : null;
    } catch (error) {
      if (error instanceof NoSuchKey || (error as { name?: string }).name === "NoSuchKey") return null;
      throw error;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const object of page.Contents ?? []) if (object.Key) keys.push(object.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** Files kept in memory: unit and integration tests. */
export class MemoryFileStorage implements FileStorage {
  readonly files = new Map<string, { body: Uint8Array; contentType: string }>();

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    this.files.set(key, { body: Uint8Array.from(body), contentType });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const file = this.files.get(key);
    return file ? Uint8Array.from(file.body) : null;
  }

  async list(prefix: string): Promise<string[]> {
    return [...this.files.keys()].filter((key) => key.startsWith(prefix));
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }
}

let shared: FileStorage | null | undefined;

/** The app's storage from the environment, made once; null when S3 is not set up. */
export function fileStorage(env: Env = process.env): FileStorage | null {
  if (shared === undefined) {
    const settings = s3SettingsFromEnv(env);
    shared = settings ? new S3FileStorage(settings) : null;
  }
  return shared;
}
