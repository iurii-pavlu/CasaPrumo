import { describe, expect, it } from "vitest";
import { backupForRestore } from "./restore";
import type { BaseBackup } from "./types";

const backup = (name: string, finished: string): BaseBackup => ({
  name,
  startTime: new Date(new Date(finished).getTime() - 60_000),
  finishTime: new Date(finished),
  compressedSize: 1,
  uncompressedSize: 1,
  userData: null,
});

describe("which backup a restore uses (B-37b)", () => {
  const list = [
    backup("base_000000010000000000000009", "2026-12-20T06:01:00Z"),
    backup("base_000000010000000000000003", "2026-12-18T06:01:00Z"),
    backup("base_000000010000000000000006", "2026-12-19T06:01:00Z"),
  ];

  it("takes the newest backup, or for a point in time the newest that finished before it", () => {
    expect(backupForRestore(list, null)?.name).toBe("base_000000010000000000000009");
    expect(backupForRestore(list, new Date("2026-12-19T21:30:00-03:00"))?.name).toBe(
      "base_000000010000000000000006",
    );
    expect(backupForRestore(list, new Date("2026-12-19T06:01:00Z"))?.name).toBe(
      "base_000000010000000000000006",
    );
  });

  it("has none before the first backup or in an empty store", () => {
    expect(backupForRestore(list, new Date("2026-12-17T12:00:00Z"))).toBeNull();
    expect(backupForRestore([], null)).toBeNull();
  });
});
