import { describe, expect, it } from "vitest";
import { FileStorageConfigError, MemoryFileStorage, s3SettingsFromEnv } from "./storage";

const full = {
  S3_ENDPOINT: "http://127.0.0.1:8333",
  S3_BUCKET: "casa-prumo-files",
  S3_ACCESS_KEY_ID: "casaprumo",
  S3_SECRET_ACCESS_KEY: "test-only",
};

describe("S3 file storage settings (B-16)", () => {
  it("none set: no storage; all set: path-style by default", () => {
    expect(s3SettingsFromEnv({})).toBeNull();
    expect(s3SettingsFromEnv({ S3_REGION: "us-east-1", S3_FORCE_PATH_STYLE: "true" })).toBeNull();
    expect(s3SettingsFromEnv(full)).toEqual({
      endpoint: "http://127.0.0.1:8333",
      region: "us-east-1",
      bucket: "casa-prumo-files",
      accessKeyId: "casaprumo",
      secretAccessKey: "test-only",
      forcePathStyle: true,
    });
    expect(s3SettingsFromEnv({ ...full, S3_FORCE_PATH_STYLE: "false" })?.forcePathStyle).toBe(false);
  });

  it("half set or a bad address is an error that names what is wrong", () => {
    expect(() => s3SettingsFromEnv({ ...full, S3_SECRET_ACCESS_KEY: " " })).toThrow(/S3_SECRET_ACCESS_KEY/);
    expect(() => s3SettingsFromEnv({ ...full, S3_ENDPOINT: "seaweed:8333" })).toThrow(FileStorageConfigError);
    expect(() => s3SettingsFromEnv({ ...full, S3_ENDPOINT: "ftp://x" })).toThrow(/http/);
  });

  it("memory storage returns a copy of what was put, null for a missing key", async () => {
    const storage = new MemoryFileStorage();
    const body = Uint8Array.of(1, 2, 3);
    await storage.put("a/b.pdf", body, "application/pdf");
    body[0] = 9;
    expect(await storage.get("a/b.pdf")).toEqual(Uint8Array.of(1, 2, 3));
    expect(await storage.get("missing")).toBeNull();
  });

  it("lists one folder only and deletes a file for good (LGPD erasure, C-30)", async () => {
    const storage = new MemoryFileStorage();
    for (const key of ["jobs/1/a.jpg", "jobs/1/measurements/b.jpg", "jobs/10/c.jpg", "quotes/1/d.pdf"])
      await storage.put(key, Uint8Array.of(1), "image/jpeg");
    expect(await storage.list("jobs/1/")).toEqual(["jobs/1/a.jpg", "jobs/1/measurements/b.jpg"]);
    await storage.delete("jobs/1/a.jpg");
    await storage.delete("jobs/1/a.jpg");
    expect(await storage.list("jobs/1/")).toEqual(["jobs/1/measurements/b.jpg"]);
  });
});
