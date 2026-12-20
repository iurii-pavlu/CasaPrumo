import { describe, expect, it } from "vitest";
import { compareRestore, isFirstSunday, parseSnapshot, restoreFreeBytesNeeded } from "./restore-test";
import type { DatabaseSnapshot } from "./types";

const live: DatabaseSnapshot = {
  tables: { orders: 25, payments: 10, audit_events: 300, backup_runs: 4 },
  auditSeq: 300,
  auditHash: "h300",
  bytes: 9_000_000,
};
const byName = (checks: ReturnType<typeof compareRestore>) =>
  Object.fromEntries(checks.map((c) => [c.name, c]));

describe("restore test (B-37a)", () => {
  it("passes a copy identical to the live database", () => {
    const checks = byName(
      compareRestore(live, { ...live, tables: { ...live.tables, backup_runs: 3 } }, "h300", true),
    );
    expect(Object.values(checks).every((c) => c.ok)).toBe(true);
    expect(checks.tables.detail).toBe("row counts equal");
    expect(checks.journal.detail).toBe("identical up to entry 300");
  });

  it("fails a journal that differs, an old copy, and missing or short key tables", () => {
    expect(byName(compareRestore(live, live, "other", true)).journal).toMatchObject({ ok: false });
    expect(
      byName(compareRestore(live, { ...live, auditSeq: 310, auditHash: "h310" }, null, true)).journal,
    ).toMatchObject({
      ok: false,
    });
    const old = byName(compareRestore(live, { ...live, auditSeq: 280, auditHash: "h280" }, "h280", true));
    expect(old.recent).toMatchObject({ ok: false });
    expect(old.recent.detail).toContain("ends at journal entry 280");
    // Data changed after the restore point: counts are not compared.
    expect(old.tables).toMatchObject({ ok: true });
    const short = byName(
      compareRestore(live, { ...live, tables: { ...live.tables, payments: 9 } }, "h300", true),
    );
    expect(short.tables).toMatchObject({ ok: false, detail: "row counts differ: payments 9 of 10" });
    const { payments: _payments, ...rest } = live.tables;
    void _payments;
    const missing = byName(compareRestore(live, { ...live, tables: rest }, "h300", true));
    expect(missing.tables).toMatchObject({ ok: false, detail: "missing in the copy: payments" });
    expect(
      byName(compareRestore(live, { ...live, auditSeq: null, auditHash: null }, null, true)).journal,
    ).toMatchObject({
      ok: false,
    });
  });

  it("does not ask a copy from another store to be current", () => {
    const checks = byName(compareRestore(live, { ...live, auditSeq: 200, auditHash: "h200" }, "h200", false));
    expect(checks.recent).toMatchObject({ ok: true, skipped: true });
    expect(checks.journal).toMatchObject({ ok: true });
  });

  it("reads the snapshot line and refuses a bad one", () => {
    expect(parseSnapshot('{"tables":{"orders":"25"},"auditSeq":"7","auditHash":"abc","bytes":123}')).toEqual({
      tables: { orders: 25 },
      auditSeq: 7,
      auditHash: "abc",
      bytes: 123,
    });
    expect(parseSnapshot('{"tables":{},"auditSeq":null,"auditHash":null,"bytes":1}').auditSeq).toBeNull();
    expect(() => parseSnapshot('{"tables":{"orders":-1}}')).toThrow(/Bad row count/);
    expect(() => parseSnapshot("not json")).toThrow();
  });

  it("runs on the first Sunday of the month only", () => {
    expect(isFirstSunday("2027-01-03")).toBe(true);
    expect(isFirstSunday("2027-01-10")).toBe(false);
    expect(isFirstSunday("2027-01-04")).toBe(false);
    expect(isFirstSunday("2026-11-01")).toBe(true);
    expect(isFirstSunday("2026-12-06")).toBe(true);
    expect(isFirstSunday("2026-12-07")).toBe(false);
  });

  it("asks for room for the copy and a reserve for the live database", () => {
    const gib = 1024 ** 3;
    expect(restoreFreeBytesNeeded(3 * gib)).toBe(8 * gib);
    expect(restoreFreeBytesNeeded(0)).toBe(2 * gib);
  });
});
